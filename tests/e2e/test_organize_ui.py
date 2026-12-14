import time

import pytest

pw = pytest.importorskip("playwright.sync_api")
from playwright.sync_api import expect  # noqa: E402
from test_ui import browser, goto, ui, wait_job  # noqa: E402,F401  (fixtures)

DAY = 86400
MOD = "CSCI.999 Test Module"


def add(ui, cid, short, folder, start, end):
    ui.ctx.courses.upsert({"id": cid, "shortname": short, "fullname": short + " module", "startdate": start, "enddate": end}, folder, True, 1)
    (ui.ctx.root / folder / "misc").mkdir(parents=True, exist_ok=True)
    (ui.ctx.root / folder / "misc" / "Lecture 1 slides.pdf").write_text("slides")
    (ui.ctx.root / folder / "misc" / "Workshop 2 sheet.pdf").write_text("sheet")
    ui.ctx.conn.commit()


def organize(ui):
    goto(ui, "files")
    ui.page.get_by_role("button", name="Organize", exact=True).click()
    ui.page.wait_for_selector(".org.organizing .otasks")
    ui.page.wait_for_timeout(600)


def clean(ui):
    ui.page.wait_for_timeout(300)
    assert [e for e in ui.page.errors if e[0] in ("pageerror", "error")] == [], ui.page.errors


def test_organize_opens_on_three_tidy_ups_with_their_own_options(ui, tmp_path):
    organize(ui)
    page = ui.page
    tasks = page.locator(".otask h3").all_inner_texts()
    assert tasks == ["Tidy inside modules", "Sort modules into years", "Divide a year by type"]
    assert page.locator("#ot-tidy").get_by_label("Layout for this plan").count() == 1
    assert page.locator("#ot-type").inner_text().endswith("No year folders yet: sort modules into years first.")
    assert page.locator(".pane.right").get_by_role("button", name="Apply").count() == 0 and page.locator("#oapply").count() == 0
    page.screenshot(path=str(tmp_path / "organize-tasks.png"))
    page.get_by_role("button", name="Plan all modules").click()
    page.wait_for_selector(".pane.plan .obar")
    assert page.locator(".pane.plan header h2").inner_text() == "Tidy inside modules"
    page.get_by_role("button", name="Discard plan").click()
    page.wait_for_selector(".otasks")
    clean(ui)


def test_sort_into_years_moves_module_folders_keeps_moodle_matching_and_undoes(ui, tmp_path):
    now = int(time.time())
    add(ui, 101, "SCC.110", "SCC.110 Programming", now - 800 * DAY, now - 500 * DAY)
    add(ui, 102, "SCC.201", "SCC.201 Databases", now - 400 * DAY, now - 150 * DAY)
    organize(ui)
    page = ui.page
    page.locator("#oyears").click()
    page.wait_for_selector(".ytree")
    assert page.locator(".pane.plan header h2").inner_text() == "Sort modules into years"
    assert page.locator(".ytree .frow.ymod.mv").evaluate_all("(rs) => rs.map((r) => r.dataset.to)") == ["Y1/SCC.110 Programming", "Y2/SCC.201 Databases"]
    assert page.locator(f'.ytree .frow.ymod[data-to="{MOD}"] .ywhy').inner_text() == "Not ended"
    page.wait_for_function("document.querySelectorAll('.oarrows .ar').length === 2")
    page.screenshot(path=str(tmp_path / "organize-years.png"))
    page.get_by_label("Which modules").select_option("all")
    page.wait_for_selector(f'.ytree .frow.ymod.mv[data-to="Y9/{MOD}"]')
    page.get_by_label("Year folder for SCC.201 Databases").select_option("Y3")
    expect(page.locator('.ytree .frow.ymod[data-now="SCC.201 Databases"]')).to_have_attribute("data-to", "Y3/SCC.201 Databases")
    assert "3 module folders to move" in page.locator(".hint").inner_text()
    page.locator("#oapply").click()
    page.wait_for_selector(".toast >> text=Sorted 3 modules")
    folders = {c["id"]: c["folder_rel"] for c in ui.ctx.courses.tracked()}
    assert folders[101] == "Y1/SCC.110 Programming" and folders[102] == "Y3/SCC.201 Databases" and folders[7] == f"Y9/{MOD}"
    assert (ui.ctx.root / "Y1/SCC.110 Programming/misc/Lecture 1 slides.pdf").read_text() == "slides"
    page.get_by_role("button", name="Check Moodle").click()
    wait_job(ui)
    course = ui.ctx.courses.get(7)
    assert course["tracked"] and course["folder_rel"] == f"Y9/{MOD}"
    waiting = [r.rel_path for r in ui.ctx.files.by_course(7) if r.status == "pending"]
    assert waiting and all(p.startswith(f"Y9/{MOD}/") for p in waiting)
    page.get_by_role("button", name="Undo last organize").click()
    page.wait_for_selector(".toast >> text=Organize undone")
    folders = {c["id"]: c["folder_rel"] for c in ui.ctx.courses.tracked()}
    assert folders[101] == "SCC.110 Programming" and folders[102] == "SCC.201 Databases" and folders[7] == MOD
    assert not (ui.ctx.root / "Y1").exists() and (ui.ctx.root / MOD).is_dir()
    clean(ui)


def test_divide_a_year_by_type_plans_every_module_in_it(ui, tmp_path):
    add(ui, 103, "SCC.312", "Y3/SCC.312 Compilers", 0, 0)
    add(ui, 104, "SCC.300", "Y3/SCC.300 Project", 0, 0)
    organize(ui)
    page = ui.page
    page.get_by_role("button", name="Plan Y3 by type").click()
    page.wait_for_selector(".pane.plan .otree")
    assert page.locator(".pane.plan header h2").inner_text() == "Divide Y3 by type"
    assert page.locator(".pane.plan .obar").get_by_label("Layout for this plan").count() == 0
    tos = sorted(page.locator(".otree .frow.rf.mv").evaluate_all("(rs) => rs.map((r) => r.dataset.to)"))
    assert tos == ["Y3/SCC.300 Project/Lectures/Lecture 1 slides.pdf", "Y3/SCC.300 Project/Workshops/Workshop 2 sheet.pdf",
                   "Y3/SCC.312 Compilers/Lectures/Lecture 1 slides.pdf", "Y3/SCC.312 Compilers/Workshops/Workshop 2 sheet.pdf"]
    page.screenshot(path=str(tmp_path / "organize-type.png"))
    page.locator("#oapply").click()
    page.wait_for_selector(".toast >> text=Organized")
    assert (ui.ctx.root / "Y3/SCC.312 Compilers/Workshops/Workshop 2 sheet.pdf").read_text() == "sheet"
    clean(ui)
