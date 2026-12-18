// ple_schema.js — PLE constant definitions
// Source: PLE_Type_Reference.md (verified against 129 Nuendo presets)
// All values are ground-truth; do not modify without re-verification.

// ── processType ───────────────────────────────────────────────────────────────
const PLE_PROCESS_TYPE = {
    delete:    0,
    transform: 1,
    select:    6,
    deselect:  8,
};

// ── Context ───────────────────────────────────────────────────────────────────
const PLE_CONTEXT = {
    track: 0,
    event: 1,
    both:  2,
};

// ── leToken Digit values ──────────────────────────────────────────────────────
const PLE_TOKEN = {
    open:  101,  // (
    close: 102,  // )
    and:   103,  // AND
    or:    104,  // OR
};

// ── Filter Type values (comparison operators) ─────────────────────────────────
const PLE_TYPE = {
    equals:              200,
    notEquals:           201,
    greaterThan:         202,
    greaterOrEqual:      203,
    lessThan:            204,
    lessOrEqual:         205,
    insideBarRange:      206,
    insideRange:         207,
    outsideBarRange:     208,
    outsideRange:        209,
    contains:            210,
    propertyIsSet:       211,
    propertyNotSet:      212,
    allTypes:            214,
    beforeCursor:        216,
    afterCursor:         217,
    insideCycle:         218,
    insideTrackCycle:    219,
    exactlyMatchCycle:   220,
    notContains:         221,
    insideSelectedMarker:222,
    outsideCycle:        223,
    notSet:              224,
};

// ── leMediaTypeTarget — LeMediaTypeValue.Val ──────────────────────────────────
const PLE_MEDIA_TYPE = {
    audio:       0,
    midi:        1,
    automation:  2,
    marker:      3,
    key:         4,
    arranger:    5,
    tempo:       6,
    timeSignature: 7,
    chord:       8,
    scale:       9,
    video:       10,
    group:       11,
    fx:          12,
    device:      13,
    vca:         14,
};

// ── leContainerTypeTarget — LeContainerTypeValue.Val ──────────────────────────
const PLE_CONTAINER_TYPE = {
    folder: 0,
    track:  1,
    part:   2,
    event:  3,
};

// ── leFlagsTarget — LeFlagsValue.Value ───────────────────────────────────────
const PLE_FLAG = {
    muted:              0,
    selected:           1,
    empty:              2,
    hasNoteExpression:  3,
    validVST3:          4,
    hidden:             5,
    hasTrackVersions:   6,
    followsChordTrack:  7,
    disabled:           8,
    parentSelected:     9,
};

// ── leActionTargetColor — Function ────────────────────────────────────────────
const PLE_COLOR_FN = {
    set:       312,
    increment: 360,
    decrement: 361,
};

// ── leActionTargetName — Function ─────────────────────────────────────────────
const PLE_NAME_FN = {
    replace:      326,
    append:       327,
    prepend:      328,
    generate:     329,
    findReplace:  330,
    eraseBefore:  365,
    eraseAfter:   366,
    eraseStart:   367,
    eraseEnd:     368,
};

// ── leActionTargetStart / leActionTargetLength — Function ─────────────────────
const PLE_TIME_FN = {
    add:             304,
    subtract:        306,
    multiply:        307,
    divide:          308,
    round:           309,
    randomInRange:   310,
    relativeRandom:  311,
    set:             312,
    moveToCursor:    358,  // Start only
};

// ── leActionTargetTrackOp — Function ──────────────────────────────────────────
const PLE_TRACK_OP_FN = {
    folder:         331,
    record:         332,
    monitor:        333,
    solo:           334,
    mute:           335,
    automationRead: 337,
    automationWrite:338,
    eqBypass:       339,
    insertsbypass:  340,
    sendsbypass:    341,
    lanesActive:    342,
    hideTrack:      343,
    timeDomain:     344,
    connectOutput:  346,
    connectInput:   369,
    sendSlotByNum:  370,
    insertSlotByNum:371,
};

// ── leActionTargetTrackOp — LeGenericOpValue.Val ──────────────────────────────
const PLE_OP_VAL = {
    enable:  0,
    disable: 1,
    toggle:  2,
};

// ── leActionTargetTrim — Function ─────────────────────────────────────────────
const PLE_TRIM_FN = {
    multiply: 307,
    divide:   308,
    addDb:    362,
    reduceDb: 363,
};

// ── Action Type constants (internal, used by composer) ────────────────────────
const PLE_ACTION_TYPE = {
    color:   4014,
    name:    4007,
    start:   4000,
    length:  4001,
    trackOp: 4012,
    trim:    4013,
};

// ── DSL target name → filter class name ──────────────────────────────────────
const PLE_FILTER_CLASS = {
    mediaType:     'leMediaTypeTarget',
    containerType: 'leContainerTypeTarget',
    flags:         'leFlagsTarget',
    name:          'leNameTypeTarget',
    color:         'leColorTypeTarget',
    outputName:    'leOutputNameTarget',
    length:        'leLengthTarget',
    position:      'lePositionTarget',
};

// ── Preset base directory (written by C++ writeFile handler) ──────────────────
// Must be the root PLE directory — subdirectories are not scanned by Nuendo's
// "Process Project Logical Editor" command and won't appear in key commands.
const PLE_PRESET_DIR = "";
