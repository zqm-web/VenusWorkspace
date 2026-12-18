// Build-time authoring utility for the bundled listening fixtures.
#include <harken/Harken.h>
#include <harken/core/CurrentWorldArtifact.h>
#include <harken/core/MediaContentRevision.h>
#include <harken/param/VariableService.h>
#include <bit>
#include <fstream>
#include <iterator>
#include <string>
#include <algorithm>
#include <vector>

static int readSound(const std::string& file, VnObjectId id, harken::PlayablePropertyProgramViewV1& sound,
                     unsigned channels = 1) {
    std::ifstream input(file, std::ios::binary);
    std::vector<char> raw{std::istreambuf_iterator<char>(input), {}};
    if (raw.empty() || raw.size() % (2 * channels)) return 2;
    std::vector<std::vector<float>> pcm(channels);
    for (size_t i = 0; i < raw.size(); i += 2) {
        uint16_t bits = uint8_t(raw[i]) | (uint16_t(uint8_t(raw[i + 1])) << 8);
        pcm[(i / 2) % channels].push_back(std::bit_cast<int16_t>(bits) / 32768.0f);
    }
    std::vector<const float*> planes;
    for (auto& channel : pcm) planes.push_back(channel.data());
    sound.contentPropertyKind = harken::playableproperties::ContentPropertyKindV1::Sound;
    sound.stableId = id;
    if (!harken::ComputeMediaPcmContentRevisionV1(48000, channels, pcm[0].size(), planes.data(), 1, &sound.contentRevision)) return 3;
    sound.routeStableId = VN_BUS_MASTER;
    sound.compatibilityFingerprint = 1;
    sound.payload.presentMask = harken::kResolvedSectionGroupPropertyMaskV1;
    sound.payload.values[3].bits = 1;
    sound.payload.values[6].objectId = VN_BUS_MASTER;
    sound.payload.values[11].bits = sound.payload.values[16].bits = std::bit_cast<uint32_t>(1.0f);
    sound.programSemanticFingerprint = harken::ComputePlayablePropertyFingerprintV1(sound);
    return 0;
}

int main(int argc, char** argv) {
    const bool arrangement = argc == 4 && std::string(argv[1]) == "--arrangement";
    const bool preview = argc == 6 && std::string(argv[1]) == "--preview";
    const bool mapped = argc == 5 && std::string(argv[1]) == "--xy-parameters";
    const bool xy = mapped || (argc == 5 && std::string(argv[1]) == "--xy");
    const bool bank = xy || (argc == 5 && std::string(argv[1]) == "--bank");
    if (!arrangement && !preview && !bank && argc != 3) return 1;
    const uint64_t previewNamespace = (preview || bank) ? std::stoull(argv[2]) : 0;
    const unsigned channels = preview ? std::stoul(argv[3]) : 1;
    if (channels != 1 && channels != 2) return 1;
    std::ifstream recipe;
    unsigned soundCount = 1, actionCount = 1;
    unsigned spatial = 0;
    std::vector<unsigned> bankChannels;
    std::vector<std::string> bankFiles;
    std::vector<unsigned> loopCounts;
    if (arrangement) {
        recipe.open(argv[2]);
        if (!(recipe >> soundCount >> actionCount) || !soundCount || !actionCount) return 1;
    } else if (bank) {
        recipe.open(argv[3]);
        if (!(recipe >> soundCount) || !soundCount) return 1;
        if (mapped && (!(recipe >> spatial) || spatial > 1)) return 1;
        actionCount = soundCount;
        bankChannels.resize(soundCount);
        bankFiles.resize(soundCount);
        loopCounts.assign(soundCount, 1);
        for (unsigned i = 0; i < soundCount; ++i) {
            if (!(recipe >> bankChannels[i] >> bankFiles[i]) ||
                (bankChannels[i] != 1 && bankChannels[i] != 2)) return 1;
            if (xy && (!(recipe >> loopCounts[i]) || loopCounts[i] > 1)) return 1;
        }
    }
    std::vector<harken::PlayablePropertyProgramViewV1> sounds(soundCount);
    for (unsigned i = 0; i < soundCount; ++i) {
        VnObjectId id = arrangement ? VnObjectId{0x58170abc47514638ull, 256u + i}
                        : bank ? VnObjectId{previewNamespace, 100u + i}
                               : VnObjectId{preview ? previewNamespace : 0x3da91a64b9474560ull, 101};
        const std::string pcmPath = arrangement ? (std::to_string(i) + ".pcm")
                                    : bank ? bankFiles[i]
                                    : (preview ? argv[4] : argv[1]);
        const unsigned ch = bank ? bankChannels[i] : channels;
        if (int rc = readSound(pcmPath, id, sounds[i], ch)) return rc;
        if (xy) {
            sounds[i].payload.presentMask |= HK_PACK_PROPERTY_BIT(HK_PACK_PROPERTY_LOOP_COUNT);
            sounds[i].payload.values[3].bits = loopCounts[i];
            // Spread is audible on a spatial voice. Preserve the original 2D image otherwise.
            sounds[i].payload.values[HK_PACK_PROPERTY_SPATIAL_IS3D_ENABLED - 1].bits = spatial;
        }
        sounds[i].authoredStableOrder = i;
        sounds[i].programSemanticFingerprint = harken::ComputePlayablePropertyFingerprintV1(sounds[i]);
    }
    using namespace harken;
    std::vector<VariableDefinitionV1> variables;
    if (mapped) {
        unsigned count = 0;
        if (!(recipe >> count) || !count) return 1;
        variables.resize(count);
        for (unsigned i = 0; i < count; ++i) {
            auto& var = variables[i];
            var.variableId.high = previewNamespace;
            var.kind = VariableKindV1::Smooth;
            if (!(recipe >> var.variableId.low >> var.rangeMin >> var.rangeMax >> var.defaultValue)) return 1;
        }
    } else if (bank) {
        variables.resize(xy ? 3 : 2);
        variables[0].variableId = {previewNamespace, 1};
        variables[0].kind = VariableKindV1::Smooth;
        variables[0].rangeMin = xy ? 0.0f : -96.0f;
        variables[0].rangeMax = xy ? 2.0f : 24.0f;
        variables[0].defaultValue = xy ? 1.0f : 0.0f;
        variables[1].variableId = {previewNamespace, 2};
        variables[1].kind = VariableKindV1::Smooth;
        variables[1].rangeMin = -2400.0f;
        variables[1].rangeMax = 2400.0f;
        variables[1].defaultValue = 0.0f;
        if (xy) {
            variables[2].variableId = {previewNamespace, 3};
            variables[2].kind = VariableKindV1::Smooth;
            variables[2].rangeMin = 20.0f;
            variables[2].rangeMax = 20000.0f;
            variables[2].defaultValue = 20000.0f;
        }
    }
    std::vector<ActionProgramViewV1> actions(actionCount);
    std::vector<ActionStepProgramViewV1> steps(actionCount);
    std::vector<TrackScheduleProgramViewV1> tracks(arrangement ? actionCount : 0);
    std::vector<std::vector<ScheduleClipPlacementV1>> placements(actionCount);
    std::vector<PlayableOccurrencePropertyViewV1> occurrences;
    auto reference = [](const PlayablePropertyProgramViewV1& row, PlayableKindV1 kind) {
        PlayableRefV1 ref{};
        ref.kind = kind;
        ref.stableId = row.stableId;
        ref.expectedProgramSemanticFingerprint = row.programSemanticFingerprint;
        ref.routeStableId = row.routeStableId;
        ref.contentRevision = row.contentRevision;
        ref.compatibilityFingerprint = row.compatibilityFingerprint;
        return ref;
    };
    ContainerWorldInstallViewV1 world{};
    for (unsigned i = 0; i < actionCount; ++i) {
        auto& action = actions[i];
        uint64_t hi = (preview || bank) ? previewNamespace : 0x3da91a64b9474560ull;
        uint64_t lo = bank ? (1000u + i) : 91u;
        unsigned count = 1;
        if (arrangement && (!(recipe >> hi >> lo >> count) || !count)) return 1;
        action.actionStableId = {hi, lo};
        auto& step = steps[i];
        step.opcode = ActionOpcodeV1::Play;
        unsigned targetProperty = bank ? i : 0;
        if (arrangement) {
            auto property = sounds.front();
            property.stableId = {hi, 512u + i};
            property.contentPropertyKind = playableproperties::ContentPropertyKindV1::Track;
            property.authoredStableOrder = soundCount + i;
            property.contentRevision = 1;
            property.programSemanticFingerprint = ComputePlayablePropertyFingerprintV1(property);
            targetProperty = static_cast<unsigned>(sounds.size());
            sounds.push_back(property);
            auto& track = tracks[i];
            track.rootDefinition = reference(property, PlayableKindV1::Track);
            placements[i].resize(count);
            for (unsigned j = 0; j < count; ++j) {
                unsigned target;
                int64_t start;
                if (!(recipe >> target >> start) || target >= soundCount || start < 0) return 1;
                auto& clip = placements[i][j];
                clip.authoredStart = start;
                clip.stablePlacementOrdinal = j;
                clip.stableOccurrenceOrdinal = j+1;
                clip.clipId = {hi, 1024u + occurrences.size()};
                clip.clipGuidLow = clip.clipId.low;
                clip.content = reference(sounds[target], PlayableKindV1::Sound);
                PlayableOccurrencePropertyViewV1 occurrence{};
                occurrence.parentKind = property.contentPropertyKind;
                occurrence.parentStableId = property.stableId;
                occurrence.parentProgramSemanticFingerprint = property.programSemanticFingerprint;
                occurrence.stableOccurrenceOrdinal = j+1;
                occurrence.childPlayable = clip.content;
                occurrence.payload.values[3].bits = 1;
                occurrence.payload.values[11].bits = occurrence.payload.values[16].bits = std::bit_cast<uint32_t>(1.0f);
                occurrence.occurrenceSemanticFingerprint = ComputePlayableOccurrenceFingerprintV1(occurrence);
                occurrences.push_back(occurrence);
            }
            track.placementCount = count;
            track.placements = placements[i].data();
            track.scheduleSemanticFingerprint = ComputeTrackScheduleFingerprintV1(track);
        }
        step.target.kind = arrangement ? ActionTargetKindV1::Track : ActionTargetKindV1::Sound;
        step.target.stableId = sounds[targetProperty].stableId;
        step.target.expectedProgramSemanticFingerprint = sounds[targetProperty].programSemanticFingerprint;
        for (auto* t : {&step.delay, &step.fade, &step.cooldown}) {
            t->domain = AuthoredTimeDomainV1::AbsoluteNanoseconds;
            t->denominator = 1;
        }
        action.steps = &step;
        action.stepCount = action.expandedStepOccurrenceCount = action.expandedFiringCount = 1;
        action.programSemanticFingerprint = ComputeActionProgramFingerprintV1(action);
    }
    world.variables = variables.empty() ? nullptr : variables.data();
    world.variableCount = static_cast<unsigned>(variables.size());
    world.trackScheduleCount = static_cast<unsigned>(tracks.size());
    world.trackSchedules = tracks.empty() ? nullptr : tracks.data();
    world.playableOccurrenceCount = static_cast<unsigned>(occurrences.size());
    world.playableOccurrences = occurrences.empty() ? nullptr : occurrences.data();
    world.playableProperties = sounds.data();
    world.playablePropertyCount = static_cast<unsigned>(sounds.size());
    world.actions = actions.data();
    world.actionCount = actionCount;
    world.capacity.maxVariableDefinitions = std::max<uint32_t>(2u, static_cast<uint32_t>(variables.size()));
    world.capacity.maxActionDefinitions = world.capacity.maxActionStepsTotal = std::max<uint32_t>(1u, actionCount);
    world.capacity.maxActionStepsPerDefinition = 1;
    world.identity.capabilityMask = kWorldCapabilityPlayableProperties | kWorldCapabilityActionDefinitions |
        (variables.empty() ? 0ull : kWorldCapabilityVariableDefinitions);
    world.identity.runtimeSemanticFingerprint = harken::ComputeCurrentWorldFingerprintV5(world);
    std::vector<uint8_t> encoded;
    if (!harken::EncodeCurrentWorldArtifactV1(world, encoded)) return 4;
    std::ofstream out(argv[argc - 1], std::ios::binary);
    out.write(reinterpret_cast<const char*>(encoded.data()), encoded.size());
    return out.good() ? 0 : 5;
}
