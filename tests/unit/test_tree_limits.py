from helpers import close_env, make_env
from studyhall.services.tree import build_tree


def kid(node, name):
    return next(k for k in node["kids"] if k["name"] == name)


def test_a_code_project_is_one_closed_entry_and_long_folders_are_counted(tmp_path):
    env = make_env(tmp_path)
    try:
        repo = env.folder / "fastjson"
        (repo / ".git").mkdir(parents=True)
        (repo / "src" / "main").mkdir(parents=True)
        for i in range(20):
            (repo / "src" / "main" / f"A{i}.java").write_text("x")
        many = env.folder / "Data"
        many.mkdir()
        for i in range(305):
            (many / f"f{i:03}.csv").write_text("x")
        mod = kid(build_tree(env.ctx)["root"], env.folder.name)
        fj = kid(mod, "fastjson")
        assert fj.get("project") and fj["kids"] == []
        data = kid(mod, "Data")
        assert len(data["kids"]) == 300 and data["more"] == 5
        env.settings.files.update(tree_max_files=0, tree_skip_projects=False)
        mod = kid(build_tree(env.ctx)["root"], env.folder.name)
        assert len(kid(mod, "Data")["kids"]) == 305 and "more" not in kid(mod, "Data")
        assert not kid(mod, "fastjson").get("project") and kid(mod, "fastjson")["kids"]
    finally:
        close_env(env)
