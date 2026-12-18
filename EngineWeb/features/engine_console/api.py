from harken.host_wire import ACTION, FIXTURES


def call(engine, owner, command, cancelled=None):
    if command["action"] == "audition":
        return engine.play_bundle(owner, lambda host_path: (FIXTURES / "tone", ACTION, 0), cancelled)
    return engine.run(owner, command)
