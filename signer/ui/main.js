const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);
function say(text, isBad = false) {
  $("note").textContent = text;
  $("note").classList.toggle("bad", isBad);
}
/** Groups of four, which are easier to compare and to write down. The spaces are not part of the value. */
function groups(id, value) {
  const parts = value.match(/.{1,4}/g).map((part) => Object.assign(document.createElement("span"), { textContent: part }));
  $(id).replaceChildren(...parts);
}

let screen = "";
function show(name) {
  if (screen === name) return;
  screen = name;
  for (const section of document.querySelectorAll("section")) section.hidden = section.id !== name;
}

/** Runs a command with its button off, so one click counts once. */
async function run(button, note, action) {
  button.disabled = true;
  say(note);
  try {
    say((await action()) ?? "");
  } catch (error) {
    say(String(error), true);
  }
  button.disabled = false;
  await refresh();
}

let asked = null;
function ask(request) {
  if (request.call === asked?.call) return;
  asked = request;
  const { Ok, Err } = request.text;
  $("question").textContent = Ok ? "Sign this?" : "This app can't sign this";
  $("text").textContent = Ok ?? Err;
  $("approve").hidden = Ok === undefined;
  $("check").hidden = Ok === undefined || !request.is_covered;
  $("missing").value = "";
  say("");
  // A click meant for something else must not land on a button that just appeared.
  for (const id of ["approve", "reject"]) $(id).disabled = true;
  setTimeout(() => {
    for (const id of ["approve", "reject"]) $(id).disabled = false;
  }, 1_000);
  show("ask");
}

let busy = false;
async function refresh() {
  if (screen === "paper" || busy) return;
  try {
    const { has_key, server, treasury } = await invoke("view");
    if (!has_key) return show("start");
    if (!treasury) return show("join");
    groups("treasury", treasury);
    $("at").textContent = server;
    if (!asked) show("idle");
    const request = await invoke("request");
    if (busy) return;
    if (request) return ask(request);
    asked = null;
    show("idle");
  } catch (error) {
    say(String(error), true);
  }
}

function paper(code) {
  groups("shown", code);
  say("");
  show("paper");
}
$("create").onclick = (e) => run(e.target, "", async () => paper(await invoke("create_key")));
for (const button of document.querySelectorAll(".show"))
  button.onclick = (e) => run(e.target, "", async () => paper(await invoke("recovery_code")));
$("saved").onclick = () => {
  $("shown").textContent = "";
  show("");
  refresh();
};
$("restore").onsubmit = (e) => {
  e.preventDefault();
  run(e.submitter, "", async () => {
    await invoke("use_code", { code: $("code").value });
    $("code").value = "";
  });
};
$("connect").onsubmit = (e) => {
  e.preventDefault();
  const [server, name, password] = ["server", "name", "password"].map((id) => $(id).value);
  run(e.submitter, "Connecting. A new treasury takes about half a minute.", async () => {
    await invoke("connect", { server, name, password });
    $("password").value = "";
  });
};
$("freeze").onclick = (e) => run(e.target, "Signing and sending…", () => invoke("freeze"));
$("disconnect").onclick = (e) => run(e.target, "", () => invoke("disconnect"));

async function answer(button, note, action) {
  busy = true; // the question must not change while it is being answered
  await run(button, note, async () => {
    try {
      const done = await action(asked.call);
      asked = null;
      return done;
    } finally {
      busy = false;
    }
  });
}
$("approve").onclick = (e) => answer(e.target, "Signing and sending…", (call) => invoke("approve", { call, missing: $("missing").value }));
$("reject").onclick = (e) => answer(e.target, "", async (call) => {
  await invoke("reject", { call });
  return "Rejected. Nothing was signed.";
});

(async function poll() {
  await refresh();
  setTimeout(poll, 2_000);
})();
