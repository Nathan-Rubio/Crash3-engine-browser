"""Each game's addresses for the comparison scripts (None = not known yet)."""

# read: the RAM window with the game's globals, copied every frame. pool: count and size of the objects, the player's
# object. lists: the first object-list head (+4: first object), eight of them, 8 bytes apart. off: field offsets.
CRASH2 = dict(
    exe="SCUS_941.54",
    pad_update=0x800158E0,      # called at the start of every frame: the place to stop at
    pad_raw=0x80069920,         # raw pad record: status 0, type 0x41 (digital), two button bytes (0 = held)
    level=0x8005F3EC,           # the level being played
    pool_ptr=0x8006CB14, player_ptr=0x8006CB10, lists=0x8006CB18,
    globals=(0x80058000, 0x18000),
    script_globals=0x8006CB70,  # GOOL g[0]
    demo_mode=0x8006CD14,       # 2 while a demo plays
    pool_count=0x60, obj_size=0x23C, player_size=0x33C,
    off=dict(script=0x14, state=0x1C, next=0x48, child=0x4C, pos=0x60, subtype=0xB4, entity=0xB8),
    # object fields worth comparing: state, position to speeds and turns, animation. The rest is scratch space, links
    # and drawing values that differ without meaning anything (--all shows them)
    fields=[0x1C] + list(range(0x60, 0xB0, 4)) + [0x100, 0x108],
    # the globals worth comparing one by one: the scripts' globals, the two random seeds, camera and clock
    watch=[(0x8006CB60, 0x8006CE00), (0x8005F220, 0x8005F224), (0x8005F29C, 0x8005F2A4), (0x8005F380, 0x8005F390),
           (0x80060944, 0x80060948), (0x800607F4, 0x8006080C), (0x80060914, 0x80060918), (0x80060930, 0x8006093C)],
)

# The same fields for SCUS_942.44 (names in tools/ghidra_scripts/NameCrash3.java, the engine's tables in runtime.ts).
CRASH3 = dict(
    exe="SCUS_942.44",
    pad_update=0x80015798,
    pad_raw=0x80065BCC,
    level=0x80060ABC,
    pool_ptr=0x80068E9C, player_ptr=0x80068E98, lists=0x80068EA0,
    globals=(0x80058000, 0x18000),
    script_globals=0x80068EF8,
    demo_mode=0x8006909C,
    pool_count=0x60, obj_size=0x23C, player_size=0x33C,
    off=dict(script=0x14, state=0x1C, next=0x48, child=0x4C, pos=0x60, subtype=0xB4, entity=0xB8),
    fields=[0x1C] + list(range(0x60, 0xB0, 4)) + [0x100, 0x108],
    # the scripts' globals, the two random seeds, camera and zone
    watch=[(0x80068EE8, 0x80069224), (0x800609D4, 0x800609DC), (0x80060A2C, 0x80060A34), (0x80065CF0, 0x80065D08),
           (0x80065D5C, 0x80065D60)],
)

GAMES = dict(crash2=CRASH2, crash3=CRASH3)


def game(name):
    g = GAMES[name]
    missing = [k for k, v in g.items() if v is None]
    if missing:
        raise SystemExit("games.py: %s's addresses are not filled in yet: %s" % (name, ", ".join(missing)))
    return g


CHARS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_!"


def eid_name(e):
    """An entry ID's five-letter name."""
    return "".join(CHARS[(e >> (1 + 6 * i)) & 63] for i in range(4, -1, -1))


def frame_size(g):
    """One recorded frame: the globals window, the pool, the player's object, and each object's script EID."""
    return g["globals"][1] + g["pool_count"] * g["obj_size"] + g["player_size"] + (g["pool_count"] + 1) * 4
