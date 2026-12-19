import { hasAiKey, providerLabel, translateLookup } from "./ai.mjs?v=34";
import { connection } from "./sync.mjs?v=15";

function normalized(text, language) {
  return text.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase(language);
}

export function createStudyLookup(element, { cards, connect, openAiSettings }) {
  const panel = element("study-lookup");
  const toggle = element("lookup-open");
  const query = element("lookup-query");
  const direction = element("lookup-from");
  const submit = element("lookup-submit");
  const status = element("lookup-status");
  const setup = element("lookup-setup");
  const result = element("lookup-result");
  const output = element("lookup-translation");
  const stacked = matchMedia("(max-width: 999px)");
  let request = 0;
  let setupAction;

  function showPanel(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) {
      panel.parentElement.scrollIntoView({ block: stacked.matches ? "start" : "nearest" });
      query.focus({ preventScroll: true });
    } else {
      toggle.focus();
    }
  }

  function resetResult() {
    request += 1;
    submit.disabled = false;
    status.textContent = "";
    status.classList.remove("error");
    result.hidden = true;
    setup.hidden = true;
  }

  function showResult(source, translation, target, note = "", examples = []) {
    status.textContent = "";
    element("lookup-source").textContent = source;
    output.textContent = translation;
    output.lang = target;
    element("lookup-note").textContent = note;
    const list = element("lookup-examples");
    list.replaceChildren(...examples.map(example => {
      const item = document.createElement("li");
      const indonesian = document.createElement("span");
      indonesian.lang = "id";
      indonesian.textContent = example.indonesian;
      const english = document.createElement("span");
      english.textContent = example.english;
      item.append(indonesian, english);
      return item;
    }));
    element("lookup-examples-section").hidden = !examples.length;
    result.hidden = false;
  }

  function showSetup() {
    const needsPairing = location.hostname === "swietychris.github.io" && !connection()?.token;
    status.textContent = needsPairing
      ? "This word isn’t in your cards. Connect this device to translate with AI."
      : "This word isn’t in your cards. Set up AI translation in AI & Voice.";
    setup.textContent = needsPairing ? "Connect devices" : "AI & Voice";
    setupAction = needsPairing ? connect : openAiSettings;
    setup.hidden = false;
  }

  toggle.addEventListener("click", () => showPanel(panel.hidden));
  element("lookup-close").addEventListener("click", () => showPanel(false));
  setup.addEventListener("click", () => setupAction?.());
  query.addEventListener("input", resetResult);
  direction.addEventListener("change", resetResult);

  element("lookup-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled) return;
    resetResult();
    const text = query.value.trim();
    if (!text) {
      status.textContent = "Type a word or phrase to look up.";
      query.focus();
      return;
    }

    if (stacked.matches && document.activeElement === query) query.blur();
    const from = direction.value;
    const target = from === "id" ? "en" : "id";
    const sourceKey = from === "id" ? "indonesian" : "english";
    const targetKey = from === "id" ? "english" : "indonesian";
    const term = normalized(text, from);
    const matches = new Map();
    for (const card of cards()) {
      if (!card.needsReview && normalized(card[sourceKey], from) === term) {
        const translation = card[targetKey];
        matches.set(normalized(translation, target), translation);
      }
    }
    if (matches.size && (navigator.onLine === false || !hasAiKey())) {
      showResult("From your cards", [...matches.values()].join("\n"), target);
      return;
    }
    if (navigator.onLine === false) {
      status.textContent = "This word isn’t in your cards. Go online to translate it.";
      return;
    }
    if (!hasAiKey()) {
      showSetup();
      return;
    }

    const current = request;
    const provider = providerLabel();
    submit.disabled = true;
    status.textContent = "Translating…";
    try {
      const { translation, note, examples } = await translateLookup(text, from);
      if (current !== request) return;
      if (translation) {
        showResult(provider + " translation", translation, target, note, examples);
        if (!examples.length) status.textContent = "Examples are unavailable. Search again to retry.";
      } else if (matches.size) {
        showResult("From your cards", [...matches.values()].join("\n"), target);
        status.textContent = "AI meanings and examples are unavailable. Search again to retry.";
      }
      else status.textContent = "No translation was returned. Check the spelling or search again.";
    } catch (error) {
      if (current !== request) return;
      if (matches.size) showResult("From your cards", [...matches.values()].join("\n"), target);
      status.classList.add("error");
      status.textContent = error?.status === 429
        ? "The translation service is busy. Try again in a moment."
        : "Couldn’t translate that just now. Check your connection and try again.";
    } finally {
      if (current === request) submit.disabled = false;
    }
  });
}
