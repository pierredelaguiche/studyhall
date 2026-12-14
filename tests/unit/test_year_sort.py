import pytest

from studyhall import config, db
from studyhall.db.repos import FileRec
from studyhall.services import reorganize
from studyhall.services.context import Ctx
from studyhall.services.layout import Layout, LayoutError
from studyhall.services.sync import COURSE_MAP, follow_modules

DAY = 86400
NOW = 1_800_000_000


@pytest.fixture
def ctx(tmp_path):
    root = tmp_path / "study"
    root.mkdir()
    home = tmp_path / "app"
    home.mkdir()
    settings = config.Settings(home=home, dest_root=root)
    conn = db.connect(home / "app.db")
    db.migrate(conn)
    value = Ctx(settings, conn)
    value.ts = lambda: NOW
    yield value
    conn.close()


def course(ctx, cid, short, folder, start, end, tracked=True):
    ctx.courses.upsert({"id": cid, "shortname": short, "fullname": short + " module", "startdate": start, "enddate": end}, folder, tracked, 1)
    if folder:
        (ctx.root / folder).mkdir(parents=True, exist_ok=True)


def by_id(plan):
    return {r["course_id"]: r for r in plan["moves"]}


def test_ended_modules_go_to_their_year_and_current_ones_stay(ctx):
    (ctx.root / "Year 2").mkdir()
    course(ctx, 1, "SCC.111", "SCC.111 Intro", NOW - 900 * DAY, NOW - 600 * DAY)
    course(ctx, 2, "SCC.211", "SCC.211 Data", NOW - 500 * DAY, NOW - 200 * DAY)
    course(ctx, 3, "SCC.311", "SCC.311 Systems", NOW - 60 * DAY, NOW + 100 * DAY)
    course(ctx, 4, "XYZ", "Club", 0, NOW - DAY)
    course(ctx, 5, "SCC.212", "Year 2/SCC.212 Nets", NOW - 500 * DAY, NOW - 200 * DAY)
    plan = reorganize.plan_years(ctx)
    r = by_id(plan)
    assert plan["which"] == "ended"
    assert r[1]["to"] == "Year 1/SCC.111 Intro" and r[1]["checked"] and r[1]["why"] == "Year 1 from the module code"
    assert r[2]["to"] == "Year 2/SCC.211 Data"
    assert r[3]["to"] == r[3]["from"] and not r[3]["checked"] and r[3]["why"] == "Not ended"
    assert r[4]["why"] == "Year unknown" and r[5]["why"] == "In a year folder"
    assert plan["count"] == 2 and plan["years"]["1"] == "Year 1" and plan["years"]["3"] == "Year 3"
    every = by_id(reorganize.plan_years(ctx, {"which": "all"}))
    assert every[3]["to"] == "Year 3/SCC.311 Systems" and every[3]["checked"]
    with pytest.raises(ValueError):
        reorganize.plan_years(ctx, {"which": "some"})


def test_the_start_date_gives_the_year_when_the_code_has_no_level(ctx):
    course(ctx, 1, "ABC", "First", NOW - 800 * DAY, NOW - 500 * DAY)
    course(ctx, 2, "DEF", "Second", NOW - 400 * DAY, NOW - 100 * DAY)
    r = by_id(reorganize.plan_years(ctx))
    assert r[1]["to"] == "Y1/First" and r[2]["to"] == "Y2/Second" and r[2]["why"] == "Year 2 from the start date"


def test_a_taken_year_place_is_a_conflict(ctx):
    course(ctx, 1, "SCC.111", "SCC.111 Intro", 0, NOW - DAY)
    (ctx.root / "Y1/SCC.111 Intro").mkdir(parents=True)
    r = by_id(reorganize.plan_years(ctx))[1]
    assert r["collision"] and not r["checked"]


def test_apply_moves_the_module_and_its_records_and_undo_brings_it_back(ctx):
    course(ctx, 1, "SCC.111", "SCC.111 Intro", 0, NOW - DAY, tracked=True)
    ctx.settings_repo.set(COURSE_MAP, {"1": "SCC.111 Intro"})
    (ctx.root / "SCC.111 Intro/Lectures").mkdir()
    (ctx.root / "SCC.111 Intro/Lectures/l1.pdf").write_text("one")
    with ctx.conn:
        ctx.files.put(FileRec(key="1:9:/l1.pdf", course_id=1, cmid=9, section_no=1, sec_name="Week 1", moodle_name="L1", filename="l1.pdf",
                              size=3, rel_path="SCC.111 Intro/Lectures/l1.pdf", status="downloaded"))
        ctx.destinations.set("1:9:/l1.pdf", "SCC.111 Intro/Lectures")
    layout = Layout(ctx)
    plan = reorganize.plan_years(ctx)
    done = reorganize.apply_years(ctx, plan, layout)
    assert (ctx.root / "Y1/SCC.111 Intro/Lectures/l1.pdf").read_text() == "one" and not (ctx.root / "SCC.111 Intro").exists()
    assert ctx.courses.get(1)["folder_rel"] == "Y1/SCC.111 Intro"
    assert ctx.files.get("1:9:/l1.pdf").rel_path == "Y1/SCC.111 Intro/Lectures/l1.pdf"
    assert ctx.destinations.all()["1:9:/l1.pdf"] == "Y1/SCC.111 Intro/Lectures"
    assert ctx.settings_repo.get(COURSE_MAP) == {"1": "Y1/SCC.111 Intro"}
    assert done["created"] == ["Y1"] and done["moved"][0]["module"] == 1
    follow_modules(ctx, ctx.root)
    assert ctx.courses.get(1)["folder_rel"] == "Y1/SCC.111 Intro"
    out = layout.undo(done["moved"], done["created"])
    assert out["skipped"] == [] and (ctx.root / "SCC.111 Intro/Lectures/l1.pdf").exists() and not (ctx.root / "Y1").exists()
    assert ctx.courses.get(1)["folder_rel"] == "SCC.111 Intro" and ctx.files.get("1:9:/l1.pdf").rel_path == "SCC.111 Intro/Lectures/l1.pdf"
    assert ctx.settings_repo.get(COURSE_MAP) == {"1": "SCC.111 Intro"}


def test_apply_takes_an_edited_year_and_refuses_stale_or_odd_places(ctx):
    course(ctx, 1, "SCC.111", "SCC.111 Intro", 0, NOW - DAY)
    layout = Layout(ctx)
    plan = reorganize.plan_years(ctx)
    plan["moves"][0]["to"] = "Y3/SCC.111 Intro"
    reorganize.apply_years(ctx, plan, layout)
    assert ctx.courses.get(1)["folder_rel"] == "Y3/SCC.111 Intro"
    with pytest.raises(ValueError, match="changed since"):
        reorganize.apply_years(ctx, plan, layout)
    fresh = reorganize.plan_years(ctx, {"which": "all"})
    for bad in ("Archive/SCC.111 Intro", "Y2/Other", "Y2/SCC.111 Intro/x"):
        with pytest.raises(ValueError):
            reorganize.apply_years(ctx, {"moves": [{**fresh["moves"][0], "to": bad, "checked": True}]}, layout)


def test_move_module_refuses_non_modules_and_undo_refuses_forged_module_moves(ctx):
    course(ctx, 1, "SCC.111", "SCC.111 Intro", 0, NOW - DAY)
    (ctx.root / "Loose").mkdir()
    layout = Layout(ctx)
    with pytest.raises(LayoutError):
        layout.move_module("Loose", "Y1/Loose")
    with pytest.raises(LayoutError):
        layout.move_module("SCC.111 Intro", "Elsewhere/Deep/SCC.111 Intro")
    out = layout.undo([{"from": "Somewhere/Deep", "to": "SCC.111 Intro", "dir": True, "module": 1}])
    assert out["restored"] == [] and (ctx.root / "SCC.111 Intro").is_dir()


def test_category_is_a_plan_layout_for_dividing_by_type(ctx):
    course(ctx, 1, "SCC.311", "Y3/SCC.311 Systems", 0, 0)
    (ctx.root / "Y3/SCC.311 Systems/Lecture 1 slides.pdf").write_text("x")
    plans = reorganize.plan_paths(ctx, ["Y3"], {"layout": "category"})["plans"]
    assert [m["to"] for m in plans[0]["moves"]] == ["Y3/SCC.311 Systems/Lectures/Lecture 1 slides.pdf"]
