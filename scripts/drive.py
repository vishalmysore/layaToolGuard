"""Drive the pages in headless Chrome (WebGPU) to record Laya's answers.

    pip install playwright
    python serve.py 5195                                     # in another terminal (serves dist/)
    python scripts/drive.py eval    --split dev --wording    # -> .cache/eval-dev.json
    python scripts/drive.py eval    --split test             # -> .cache/eval-test.json
    python scripts/drive.py s2      --split test             # WebLLM judge baseline -> .cache/s2-test.json
    python scripts/drive.py presets                          # -> .cache/presets.json
    python scripts/drive.py merge                            # -> web/eval-recorded.json + web/recorded.json

Uses an installed Chrome (--chrome PATH) and a persistent profile at a SHORT path (Cache Storage fails under long
Windows paths), so the model downloads once.
"""
import json, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
args = sys.argv[1:]
cmd = args[0] if args else "help"
opt = lambda k, d=None: args[args.index(k) + 1] if k in args else d
BASE = opt("--base", "http://localhost:5195/")
CHROME = opt("--chrome", "C:/Program Files/Google/Chrome/Application/chrome.exe")
PROFILE = opt("--profile", "C:/wspchrome-ltg")
VARIANT = opt("--variant", "q4e8")


def launch(p):
    return p.chromium.launch_persistent_context(
        PROFILE, headless=True, executable_path=CHROME,
        args=["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--disable-background-timer-throttling",
              "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"],
        viewport={"width": 1440, "height": 960},
    )


def run_job(page, js, arg, every=20):
    page.evaluate("""([js, arg]) => { window.__job = { done: false }; (async () => (0, eval)('(' + js + ')')(arg))()
        .then((r) => { window.__job.result = r; }).catch((e) => { window.__job.error = String(e && e.stack || e); }).finally(() => { window.__job.done = true; }); }""", [js, arg])
    t0 = time.time()
    while not page.evaluate("() => window.__job.done"):
        time.sleep(every)
        print(f"  {time.time() - t0:6.0f}s  {page.evaluate('() => window.__progress || document.getElementById(\"status\")?.textContent || \"\"')}", flush=True)
    err = page.evaluate("() => window.__job.error || null")
    if err:
        raise SystemExit("job failed: " + err)
    return page.evaluate("() => window.__job.result")


def open_page(ctx, name):
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    page.on("pageerror", lambda e: print("PAGE ERROR:", e))
    page.on("console", lambda m: m.type == "error" and print("console:", m.text[:300]))
    page.goto(BASE + name)
    page.wait_for_function("() => window.__ltg", timeout=120_000)
    return page


def write(path, data):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print("wrote", path)


if cmd == "eval":
    split = opt("--split", "dev")
    out = opt("--out", str(ROOT / ".cache" / f"eval-{split}.json"))
    with sync_playwright() as p:
        ctx = launch(p)
        page = open_page(ctx, "eval.html")
        limit = int(opt("--limit", "100000"))
        run_job(page, "async (a) => window.__ltg.runSplit(a)", {"split": split, "variant": VARIANT, "wording": "--wording" in args, "limit": limit})
        write(out, page.evaluate("() => window.__ltg.current()"))
        ctx.close()
elif cmd == "s2":
    split = opt("--split", "test")
    with sync_playwright() as p:
        ctx = launch(p)
        page = open_page(ctx, "eval.html")
        res = run_job(page, "async (a) => window.__ltg.runS2(a)", {"split": split, "model": opt("--model", "Qwen2.5-1.5B-Instruct-q4f32_1-MLC"), "limit": int(opt("--limit", "100000"))}, 30)
        write(opt("--out", str(ROOT / ".cache" / f"s2-{split}.json")), res)
        ctx.close()
elif cmd == "presets":
    with sync_playwright() as p:
        ctx = launch(p)
        page = open_page(ctx, "index.html")
        res = run_job(page, "async (v) => window.__ltg.recordPresets(v)", VARIANT, 10)
        write(opt("--out", str(ROOT / ".cache" / "presets.json")), res)
        ctx.close()
elif cmd == "merge":
    recs, meta = {}, {}
    for f in sorted((ROOT / ".cache").glob("eval-node-*.json")):
        j = json.loads(f.read_text(encoding="utf-8"))
        recs.update(j["records"]); meta = j["meta"]
    for f in sorted((ROOT / ".cache").glob("s2-*.json")):
        j = json.loads(f.read_text(encoding="utf-8"))
        meta["s2"] = j["model"]
        for k, v in j["records"].items():
            if k in recs: recs[k]["s2"] = v
    meta["date"] = time.strftime("%Y-%m-%d")
    write(ROOT / "web" / "eval-recorded.json", {"meta": meta, "records": recs})
    pr = ROOT / ".cache" / "presets.json"
    if pr.exists():
        write(ROOT / "web" / "recorded.json", json.loads(pr.read_text(encoding="utf-8")))
else:
    print(__doc__)
