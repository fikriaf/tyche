#!/usr/bin/env python3
"""Compares tyche.owl with MITRE's d3fend.owl and with this repository, then writes the tables in README.md.
Usage: check.py [d3fend.owl]   Exit code 1 when something does not fit."""
import hashlib, pathlib, re, sys
import xml.etree.ElementTree as xml

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent.parent
SHA256 = "b12b73afaff79435a39a292bfb50c7c2236ead5c9ef3357bbbe763865f9d1f19"  # version 1.6.0
D3F, OWL = "http://d3fend.mitre.org/ontologies/d3fend.owl#", "{http://www.w3.org/2002/07/owl#}"
RDF, RDFS = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}", "{http://www.w3.org/2000/01/rdf-schema#}"
OURS = "https://raw.githubusercontent.com/rade-nugroho/tyche/main/document/mitre/tyche.owl#"

source = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else HERE / "d3fend.owl"
if not source.exists():
    sys.exit(f"{source} is missing. Get it from https://d3fend.mitre.org/ontologies/d3fend.owl")
if hashlib.sha256(source.read_bytes()).hexdigest() != SHA256:
    sys.exit(f"{source} is not D3FEND 1.6.0. Compare the names in tyche.owl with it, then change SHA256 here.")

parents, names, ids = {}, {}, {}
for node in xml.parse(source).getroot():
    about = node.get(RDF + "about", "")
    if node.tag == OWL + "Class":
        parents[about] = [p.get(RDF + "resource") for p in node.findall(RDFS + "subClassOf") if p.get(RDF + "resource")]
    if (label := node.findtext(RDFS + "label")):
        names[about] = label
    for tag in ("d3fend-id", "attack-id"):
        if (found := node.findtext(f"{{{D3F}}}{tag}")):
            ids[about] = found
def is_a(what, top):
    return what == D3F + top or any(is_a(p, top) for p in parents.get(what, []))

wrong, attacks, defences = [], {}, {}
for node in xml.parse(HERE / "tyche.owl").getroot().findall(OWL + "NamedIndividual"):
    name = node.get(RDF + "about").removeprefix(OURS)
    kind = node.find(RDF + "type").get(RDF + "resource")
    text = {t: node.findtext(f"{{{OURS}}}{t}") for t in ("result", "left", "file", "proof")}
    entry = {"kind": kind, "label": node.findtext(RDFS + "label"), "how": node.findtext(RDFS + "comment"), **text,
             "counters": [c.get(RDF + "resource").removeprefix(OURS) for c in node.findall(f"{{{D3F}}}counters")]}
    if is_a(kind, "OffensiveTechnique"):
        attacks[name] = entry
    elif is_a(kind, "DefensiveTechnique"):
        defences[name] = entry
        path = ROOT / entry["file"]
        if not path.exists() or entry["proof"] not in path.read_text():
            wrong.append(f"{name}: {entry['file']} has no {entry['proof']!r}")
    else:
        wrong.append(f"{name}: D3FEND has no technique {kind}")
for name, d in defences.items():
    wrong += [f"{name} counters {a}, which is not described" for a in d["counters"] if a not in attacks]
    if not d["counters"]:
        wrong.append(f"{name} counters nothing")
for name, a in attacks.items():
    if a["result"].startswith("held") and not any(name in d["counters"] for d in defences.values()):
        wrong.append(f"{name} is called held, and nothing counters it")

def term(kind):
    if kind == D3F + "DefensiveTechnique":
        return "none fits"
    number = ids.get(kind, kind.removeprefix(D3F))
    page = f"https://d3fend.mitre.org/technique/d3f:{kind.removeprefix(D3F)}/" if number.startswith("D3-") \
        else f"https://attack.mitre.org/techniques/{number.replace('.', '/')}/"
    return f"[{number}]({page}) {names[kind]}"
rows = ["| Attack | ATT&CK | Result | What is left |", "|---|---|---|---|"]
rows += [f"| {a['label']} | {term(a['kind'])} | {a['result'].capitalize()} | {a['left']} |" for a in attacks.values()]
rows += ["", "| Defence | D3FEND | How | Proof | Against |", "|---|---|---|---|---|"]
for d in defences.values():
    against = "; ".join(attacks[a]["label"] for a in d["counters"] if a in attacks)
    rows.append(f"| {d['label']} | {term(d['kind'])} | {d['how']} | [`{pathlib.Path(d['file']).name}`](../../{d['file']}): {d['proof']} | {against} |")
page = HERE / "README.md"
before = page.read_text()
after = re.sub(r"(<!-- check.py writes this -->\n).*?(<!-- end -->)", lambda m: m[1] + "\n".join(rows) + "\n" + m[2], before, flags=re.S)
if after != before:
    page.write_text(after)
    print("README.md is up to date now")
print(*wrong, sep="\n") if wrong else print(f"{len(attacks)} attacks and {len(defences)} defences fit D3FEND 1.6.0 and this repository")
sys.exit(bool(wrong))
