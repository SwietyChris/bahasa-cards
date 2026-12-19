import {
  combineCollections, hasNonLatinLetters, moveCardToReview, normalizeCards, normalizeDeck, packVersion, readPack,
  restoreCardPlacement, returnCardFromReview, reviewDeckId, reviewDeckName,
} from "./cards.mjs?v=22";
import { createScanner, loadCardPhotos, saveCardPhotos } from "./capture.mjs?v=13";
import { saveCollectionPdf, saveDownload } from "./exports.mjs?v=13";

export function createAuthoring(element, { store, show, currentView, setMessage, study, resumeStudy, practice, count, speaker }) {
  const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  const byIndonesian = new Intl.Collator("id", { numeric: true, sensitivity: "base" });
  const editorForm = element("capture-form");
  const menu = element("deck-dialog");
  const importDialog = element("import-dialog");
  const deleteDialog = element("delete-card-dialog");
  const confirmDelete = element("delete-card-confirm");
  const addWordDialog = element("add-word-dialog");
  const addWordForm = element("add-word-form");
  const addWordSave = element("add-word-save");
  const addWordCancel = element("add-word-cancel");
  const addWordError = element("add-word-error");
  let onWordSaved;
  const moveDialog = element("move-card-dialog");
  const moveDeck = element("move-card-deck");
  const moveSave = element("move-card-save");
  const moveCancel = element("move-card-cancel");
  const moveError = element("move-card-error");
  let cardToMove;
  const cancelDelete = element("delete-card-cancel");
  const selection = new Set();
  let activeDeck = null;
  let editingDeck = null;
  let editor = null;
  let cardToDelete = null;
  let results = [];
  let limit = 50;
  const photoUrls = {};

  function decks() {
    return [...store.data.decks]
      .filter(deck => deck.id !== reviewDeckId)
      .sort((a, b) => byName.compare(a.name, b.name));
  }

  function nameOf(id) {
    if (!id) return "Unassigned";
    if (id === reviewDeckId) return reviewDeckName;
    return store.data.decks.find(deck => deck.id === id)?.name ?? "Deck " + id;
  }

  function locationOf(id) {
    return id ? nameOf(id) : "Library";
  }

  function cardDeckLabel(card) {
    if (card.deck === reviewDeckId) {
      return card.originDeck ? `${reviewDeckName} (from ${nameOf(card.originDeck)})` : reviewDeckName;
    }
    return nameOf(card.deck);
  }

  function renderDecks() {
    const deckList = decks();
    const scope = element("deck-search-scope");
    const selected = scope.value;
    scope.replaceChildren(
      new Option("All decks", ""),
      new Option(reviewDeckName, reviewDeckId),
      ...deckList.map(deck => new Option(deck.name, deck.id)),
    );
    scope.value = [...scope.options].some(option => option.value === selected) ? selected : "";
    const totals = new Map();
    for (const card of store.data.cards) {
      totals.set(card.deck, (totals.get(card.deck) ?? 0) + 1);
    }
    const reviewTotal = totals.get(reviewDeckId) ?? 0;
    const totalDecks = deckList.length + (reviewTotal ? 1 : 0);
    element("deck-summary").textContent = count(totalDecks, "deck") + " · " + count(store.data.cards.length, "card");
    element("no-decks").hidden = !!(deckList.length || reviewTotal);
    const makeTile = ({ id, name, subtitle, isReview = false }) => {
      const item = document.createElement("li");
      const button = document.createElement("button");
      const heading = document.createElement("strong");
      const total = document.createElement("span");
      button.type = "button";
      button.dataset.openDeck = id;
      if (isReview) button.className = "review-tile";
      heading.textContent = name;
      total.textContent = subtitle;
      button.replaceChildren(heading, total);
      item.append(button);
      return item;
    };
    const tiles = [
      makeTile({
        id: reviewDeckId,
        name: reviewDeckName,
        subtitle: reviewTotal
          ? count(reviewTotal, "card") + " · saved for review"
          : "0 cards · tap Move to Review while studying",
        isReview: true,
      }),
      ...deckList.map(deck => makeTile({
        id: deck.id,
        name: deck.name,
        subtitle: count(totals.get(deck.id) ?? 0, "card"),
      })),
    ];
    element("deck-tiles").replaceChildren(...tiles);
  }

  function openCollection(deck = null, { review = false, search, keepFilters = false } = {}) {
    setMessage();
    if (!keepFilters && (deck !== activeDeck || currentView() !== "library" || search !== undefined)) {
      element("card-search").value = search ?? "";
      element("card-search-scope").value = "current";
      element("only-review").checked = review;
      limit = 50;
    }
    activeDeck = deck;
    show("library");
  }

  function sortDeckCards(cards) {
    const sort = element("deck-sort").value;
    const sorted = [...cards];
    if (sort === "english") return sorted.sort((a, b) => byName.compare(a.english, b.english));
    if (sort === "indonesian") return sorted.sort((a, b) => byIndonesian.compare(a.indonesian, b.indonesian));
    // Cards without a timestamp keep their saved order when sorted oldest first.
    sorted.sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
    return sort === "newest" ? sorted.reverse() : sorted;
  }

  function exportCards() {
    const cards = store.data.cards;
    return activeDeck ? sortDeckCards(cards.filter(card => card.deck === activeDeck))
      : cards.filter(card => selection.has(card.id));
  }

  function updateSelection() {
    element("selection-count").textContent = selection.size.toLocaleString("en") + " selected";
    element("select-all").disabled = !results.some(card => !selection.has(card.id));
    element("deselect-all").disabled = !selection.size;
    element("select-all").textContent = element("card-search").value.trim() || element("only-review").checked
      ? "Select matches" : "Select all";
    const hasCards = activeDeck ? store.data.cards.some(card => card.deck === activeDeck) : selection.size > 0;
    element("export-excel").disabled = !hasCards;
    element("export-pdf").disabled = !hasCards;
  }

  function row(card, acrossDecks) {
    const item = document.createElement("li");
    item.className = "library-card";
    if (!activeDeck) {
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "card-check";
      checkbox.dataset.selectCard = card.id;
      checkbox.checked = selection.has(card.id);
      checkbox.setAttribute("aria-label", "Select card " + card.english);
      item.append(checkbox);
      item.classList.add("selectable-card");
    }
    const english = document.createElement(activeDeck ? "span" : "p");
    english.className = "english-cell";
    english.textContent = card.english;
    const indonesian = document.createElement(activeDeck ? "span" : "p");
    indonesian.lang = "id";
    indonesian.className = "indonesian-cell";
    indonesian.textContent = card.indonesian;
    const actions = document.createElement("div");
    actions.className = "card-end";
    if (!activeDeck || acrossDecks) {
      const name = document.createElement("span");
      name.className = "card-deck-name";
      name.textContent = cardDeckLabel(card);
      actions.append(name);
    } else if (activeDeck === reviewDeckId) {
      const origin = document.createElement("span");
      origin.className = "card-deck-name";
      origin.textContent = "From " + nameOf(card.originDeck);
      const putBack = document.createElement("button");
      putBack.type = "button";
      putBack.className = "text-button";
      putBack.dataset.returnCard = card.id;
      putBack.textContent = "Return";
      putBack.setAttribute("aria-label", "Return card " + card.english + " to " + nameOf(card.originDeck));
      actions.append(origin, putBack);
    }
    if (card.needsReview) {
      const badge = document.createElement("span");
      badge.className = "review-tag";
      badge.textContent = "Needs review";
      actions.append(badge);
    }
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "text-button";
    edit.dataset.edit = card.id;
    edit.textContent = card.needsReview ? "Review" : "Edit";
    edit.setAttribute("aria-label", edit.textContent + " card " + card.english);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "text-button danger-text";
    remove.dataset.deleteCard = card.id;
    remove.textContent = "Delete";
    remove.setAttribute("aria-label", "Delete card " + card.english);
    const move = document.createElement("button");
    move.type = "button";
    move.className = "text-button";
    move.dataset.moveCard = card.id;
    move.textContent = "Move";
    move.setAttribute("aria-label", "Move card " + card.english + " to another deck");
    actions.append(edit, move, remove);
    if (activeDeck) {
      const words = document.createElement("button");
      const prompt = document.createElement("span");
      prompt.className = "visually-hidden";
      prompt.textContent = "Practice with AI: ";
      words.type = "button";
      words.className = "deck-card-words";
      words.dataset.practiceCard = card.id;
      words.append(prompt, english, indonesian);
      item.append(words, actions);
    } else {
      item.append(english, indonesian, actions);
    }
    return item;
  }

  function renderLibrary() {
    const deckCards = activeDeck ? store.data.cards.filter(card => card.deck === activeDeck) : store.data.cards;
    const query = element("card-search").value.trim().toLocaleLowerCase();
    const acrossDecks = !!activeDeck && !!query && element("card-search-scope").value === "all";
    const cards = acrossDecks ? store.data.cards : deckCards;
    const toReview = cards.filter(card => card.needsReview).length;
    element("library-title").textContent = locationOf(activeDeck);
    element("rename-deck").hidden = !activeDeck || activeDeck === reviewDeckId;
    element("study-deck").hidden = !activeDeck;
    element("study-deck").disabled = !deckCards.some(card => !card.needsReview);
    element("card-search-scope-field").hidden = !activeDeck;
    element("deck-sort-field").hidden = !activeDeck;
    for (const id of ["export-cards", "import-open", "library-select"]) element(id).hidden = !!activeDeck;
    element("export-cards").disabled = !store.data.decks.length && !store.data.cards.length;
    element("review-field").hidden = !toReview;
    element("review-label").textContent = "Show scans to review (" + toReview + ")";
    if (!toReview) element("only-review").checked = false;
    results = cards.filter(card => (!element("only-review").checked || card.needsReview) &&
      (!query || [card.english, card.indonesian, cardDeckLabel(card)].some(text => text.toLocaleLowerCase().includes(query))));
    if (activeDeck) results = sortDeckCards(results);
    element("library-count").textContent = acrossDecks ? count(results.length, "match") + " across all decks"
      : results.length === cards.length ? count(cards.length, "card")
        : count(results.length, "match") + " in " + count(cards.length, "card");
    if (selection.size) {
      const available = new Set(store.data.cards.map(card => card.id));
      for (const id of selection) if (!available.has(id)) selection.delete(id);
    }
    updateSelection();
    const rows = results.slice(0, limit).map(card => row(card, acrossDecks));
    if (!rows.length) {
      const empty = document.createElement("li");
      empty.className = "empty-state";
      empty.textContent = cards.length
        ? "No cards match these filters."
        : activeDeck === reviewDeckId
          ? "No cards in Review right now. While studying any deck, tap Move to Review on cards you want to set aside here."
          : "Add a card by typing it or scanning both sides.";
      rows.push(empty);
    }
    element("library-cards").replaceChildren(...rows);
    element("show-more").hidden = results.length <= limit;
  }

  function refresh() {
    if (currentView() === "decks") renderDecks();
    else if (currentView() === "library") renderLibrary();
  }

  function manageDeck(id = null) {
    editingDeck = id;
    element("deck-dialog-title").textContent = id ? "Rename deck" : "New deck";
    element("deck-save").textContent = id ? "Save name" : "Create deck";
    element("deck-name").value = id ? nameOf(id) : "";
    element("deck-error").textContent = "";
    menu.showModal();
    element("deck-name").focus();
  }

  function fillPhotos(photos) {
    for (const side of ["en", "id"]) {
      const image = element(side + "-photo");
      if (photoUrls[side]) URL.revokeObjectURL(photoUrls[side]);
      if (photos[side]) photoUrls[side] = URL.createObjectURL(photos[side]);
      else delete photoUrls[side];
      image.hidden = !photos[side];
      if (photoUrls[side]) image.src = photoUrls[side];
      else image.removeAttribute("src");
    }
  }

  function enterManually({ card, draft, fromStudy = false } = {}) {
    scanner.stop();
    setMessage();
    const fromDraft = draft ?? { id: "card-" + crypto.randomUUID(), deck: activeDeck, photos: {} };
    editor = { card, draft: fromDraft, fromStudy };
    const context = editor;
    const side = card ?? fromDraft;
    element("capture-title").textContent = card?.needsReview ? "Review card" : card ? "Edit card" : "Add manually";
    element("capture-destination").textContent = locationOf(card ? card.deck : activeDeck);
    element("capture-cancel").textContent = fromStudy ? "Back to Study" : "Back";
    element("capture-delete").hidden = !card;
    element("scanner").hidden = true;
    editorForm.hidden = false;
    element("en-text").value = side.english ?? "";
    element("id-text").value = side.indonesian ?? "";
    const deckOptions = [
      new Option("Unassigned", ""),
      ...(side.deck === reviewDeckId ? [new Option(reviewDeckName, reviewDeckId)] : []),
      ...decks().map(deck => new Option(deck.name, deck.id)),
    ];
    element("capture-deck").replaceChildren(...deckOptions);
    element("capture-deck").value = side.deck ?? "";
    element("editor-deck-field").hidden = !!activeDeck && !card;
    const originNotice = element("editor-origin");
    if (card?.deck === reviewDeckId) {
      originNotice.textContent = "Currently in Review · original deck: " + nameOf(card.originDeck);
      originNotice.hidden = false;
    } else {
      originNotice.textContent = "";
      originNotice.hidden = true;
    }
    element("capture-save").textContent = card?.needsReview ? "Mark reviewed" : card ? "Save changes" : "Save card";
    const scriptIssue = hasNonLatinLetters(side.english ?? "") || hasNonLatinLetters(side.indonesian ?? "");
    element("capture-status").textContent = scriptIssue
      ? "Check the wording against the saved photo and correct the unexpected letters." : "";
    fillPhotos(fromDraft.photos);
    show("capture");
    element("en-text").focus();
    if (card) {
      loadCardPhotos(card.id).then(photos => {
        if (editor === context && currentView() === "capture") fillPhotos(photos);
      }).catch(() => {});
    }
  }

  function editCard(id, { fromStudy = false } = {}) {
    const card = store.data.cards.find(item => item.id === id);
    if (card) enterManually({ card, fromStudy });
    else if (fromStudy) setMessage("This card is no longer in your collection.");
  }

  function closeCapture() {
    if (editor?.fromStudy) resumeStudy();
    else openCollection(activeDeck, { keepFilters: true });
  }

  function requestDelete(id) {
    const card = store.data.cards.find(item => item.id === id);
    if (!card || deleteDialog.open) return;
    cardToDelete = card;
    element("delete-card-preview").textContent = card.english + "\n" + card.indonesian;
    const where = card.deck ? nameOf(card.deck) + " and the Library" : "the Library";
    element("delete-card-effect").textContent = "This removes the card from " + where + ". Saved scan photos are kept.";
    element("delete-card-error").textContent = "";
    deleteDialog.showModal();
  }

  function openMoveCard(id) {
    const card = store.data.cards.find(item => item.id === id);
    if (!card || moveDialog.open) return;
    cardToMove = card;
    element("move-card-description").textContent = card.english + " · " + card.indonesian + " · From " + nameOf(card.deck);
    const options = [...decks(), { id: reviewDeckId, name: reviewDeckName }]
      .filter(deck => deck.id !== card.deck);
    moveDeck.replaceChildren(
      new Option("Choose a deck", ""),
      ...options.map(deck => new Option(deck.name, deck.id)),
    );
    moveError.textContent = "";
    moveDialog.showModal();
  }

  moveCancel.addEventListener("click", () => moveDialog.close());
  moveDialog.addEventListener("cancel", event => {
    if (moveSave.disabled) event.preventDefault();
  });
  element("move-card-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (moveSave.disabled || !cardToMove || !moveDeck.value) return;
    const { id, deck } = cardToMove;
    const destination = moveDeck.value;
    moveSave.disabled = moveCancel.disabled = true;
    moveError.textContent = "";
    try {
      await store.change(latest => {
        const card = latest.cards.find(item => item.id === id);
        if (!card || card.deck !== deck) {
          throw new Error("This card’s location changed. Close this window and find it again.");
        }
        if (destination === reviewDeckId) return moveCardToReview(latest, id).collection;
        if (!latest.decks.some(item => item.id === destination)) {
          throw new Error("That deck is unavailable. Choose another deck.");
        }
        return restoreCardPlacement(latest, { id, deck: destination }).collection;
      }, { preserveRound: true });
      moveDialog.close();
      setMessage("Moved to " + nameOf(destination) + ".");
    } catch (error) {
      moveError.textContent = error.message;
    } finally {
      moveSave.disabled = moveCancel.disabled = false;
    }
  });

  async function saveCard(entry, { existing, preserveRound = false } = {}) {
    const [card] = normalizeCards([{ ...entry, needsReview: false }]);
    const addedAt = Date.now();
    if (entry.photos) await saveCardPhotos(card.id, entry.photos);
    await store.change(latest => {
      if (card.deck && card.deck !== reviewDeckId && !latest.decks.some(deck => deck.id === card.deck)) {
        throw new Error("This deck is unavailable. Choose another deck.");
      }
      const cards = new Map(latest.cards.map(existing => [existing.id, existing]));
      const previous = cards.get(card.id);
      if (existing && !previous) throw new Error("This card has been deleted. Go back to continue.");
      if (existing && ["english", "indonesian", "deck", "originDeck"].some(key => previous[key] !== existing[key])) {
        throw new Error("This card changed while you were editing. Go back and open the updated card before saving.");
      }
      cards.set(card.id, { ...(previous ?? { addedAt }), ...card, needsReview: card.needsReview });
      return { ...latest, cards: [...cards.values()] };
    }, { preserveRound });
    const saved = card.needsReview ? "Card saved for review in " : "Card saved in ";
    return { card, message: saved + locationOf(card.deck) + "." };
  }

  function openAddWord(deck, onSaved = setMessage) {
    if (addWordDialog.open) return;
    addWordForm.reset();
    addWordError.textContent = "";
    onWordSaved = onSaved;
    const picker = element("add-word-deck");
    picker.replaceChildren(
      new Option("Unassigned", ""),
      ...decks().map(item => new Option(item.name, item.id)),
      new Option(reviewDeckName, reviewDeckId),
    );
    picker.value = [...picker.options].some(option => option.value === deck) ? deck : "";
    addWordDialog.showModal();
  }

  addWordCancel.addEventListener("click", () => addWordDialog.close());
  addWordDialog.addEventListener("cancel", event => {
    if (addWordSave.disabled) event.preventDefault();
  });
  addWordForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (addWordSave.disabled) return;
    addWordError.textContent = "";
    const english = element("add-word-en").value;
    const indonesian = element("add-word-id").value;
    if (hasNonLatinLetters(english) || hasNonLatinLetters(indonesian)) {
      addWordError.textContent = "Use Latin letters for the English and Indonesian text.";
      return;
    }

    addWordSave.disabled = addWordCancel.disabled = true;
    try {
      const { message } = await saveCard({
        id: "card-" + crypto.randomUUID(),
        deck: element("add-word-deck").value || null,
        english,
        indonesian,
      }, { preserveRound: true });
      addWordDialog.close();
      onWordSaved(message);
    } catch (error) {
      addWordError.textContent = error.message;
    } finally {
      addWordSave.disabled = addWordCancel.disabled = false;
    }
  });

  const scanner = createScanner(element, { save: saveCard, manual: draft => enterManually({ draft }), edit: editCard });

  function startScanner() {
    setMessage();
    editor = null;
    fillPhotos({});
    element("capture-title").textContent = "Scan with camera";
    element("capture-destination").textContent = "Save to " + locationOf(activeDeck);
    element("capture-cancel").textContent = "Back";
    element("capture-delete").hidden = true;
    editorForm.hidden = true;
    element("scanner").hidden = false;
    show("capture");
    scanner.start(activeDeck);
  }

  function openImport() {
    element("import-result").hidden = true;
    element("card-file").value = "";
    importDialog.showModal();
  }

  function saveBackup() {
    const body = JSON.stringify({ version: packVersion, ...store.data }, null, 2) + "\n";
    saveDownload(new Blob([body], { type: "application/json" }), "bahasa-studio-decks.json");
  }

  async function exportList(type) {
    const rows = exportCards().map(card => ({ ...card, deckLabel: cardDeckLabel(card) }));
    if (!rows.length) return;
    const greeting = activeDeck ? nameOf(activeDeck) : "Library";
    const filename = greeting.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "cards";
    try {
      if (type === "pdf") {
        await saveCollectionPdf(rows, { title: greeting, filename: "bahasa-" + filename + ".pdf" });
      } else {
        const { makeWorkbook } = await import("./xlsx.mjs?v=13");
        saveDownload(await makeWorkbook(rows), "bahasa-" + filename + ".xlsx");
      }
    } catch {
      setMessage("Export could not finish. Try again.");
    }
  }

  element("deck-search-form").addEventListener("submit", event => {
    event.preventDefault();
    const query = element("deck-search-query");
    const search = query.value.trim();
    if (!search) {
      query.focus();
      return;
    }
    openCollection(element("deck-search-scope").value || null, { search });
    element("library-title").focus();
  });
  element("deck-tiles").addEventListener("click", event => {
    const id = event.target.closest("[data-open-deck]")?.dataset.openDeck;
    if (id) openCollection(id);
  });
  element("new-deck").addEventListener("click", () => manageDeck());
  element("rename-deck").addEventListener("click", () => manageDeck(activeDeck));
  element("deck-close").addEventListener("click", () => menu.close());
  element("deck-form").addEventListener("submit", async event => {
    event.preventDefault();
    const button = element("deck-save");
    if (button.disabled) return;
    button.disabled = true;
    const existingId = editingDeck;
    try {
      const deck = normalizeDeck({ id: existingId ?? "deck-" + crypto.randomUUID(), name: element("deck-name").value });
      if (byName.compare(deck.name, reviewDeckName) === 0) {
        throw new Error("“" + reviewDeckName + "” is reserved for your study review deck.");
      }
      await store.change(latest => {
        if (latest.decks.some(item => item.id !== deck.id && byName.compare(item.name, deck.name) === 0)) {
          throw new Error("A deck with that name already exists.");
        }
        const list = existingId ? latest.decks.map(item => item.id === deck.id ? deck : item) : [...latest.decks, deck];
        return { ...latest, decks: list };
      });
      menu.close();
      openCollection(deck.id);
      setMessage(existingId ? "Deck renamed to “" + deck.name + "”." : "Created “" + deck.name + "”.");
    } catch (error) {
      element("deck-error").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  element("study-deck").addEventListener("click", () => study(activeDeck));
  element("add-manual").addEventListener("click", () => enterManually());
  element("add-scan").addEventListener("click", startScanner);
  element("capture-cancel").addEventListener("click", closeCapture);
  const deleteFromEditor = element("capture-delete");
  deleteFromEditor.addEventListener("click", () => requestDelete(editor?.card?.id));
  editorForm.addEventListener("submit", async event => {
    event.preventDefault();
    if (!editor) return;
    const button = element("capture-save");
    if (button.disabled) return;
    const back = element("capture-cancel");
    button.disabled = deleteFromEditor.disabled = back.disabled = true;
    const context = editor;
    const { card, draft, fromStudy } = context;
    try {
      const english = element("en-text").value;
      const indonesian = element("id-text").value;
      if (hasNonLatinLetters(english)) {
        element("en-text").focus();
        throw new Error("Check the English text and replace letters outside the Latin alphabet.");
      }
      if (hasNonLatinLetters(indonesian)) {
        element("id-text").focus();
        throw new Error("Check the Bahasa Indonesia text and replace letters outside the Latin alphabet.");
      }
      const targetDeck = element("capture-deck").value || null;
      const keepOrigin = card?.deck === reviewDeckId && targetDeck === reviewDeckId;
      const saved = await saveCard({
        id: card?.id ?? draft.id, deck: targetDeck,
        ...(keepOrigin ? { originDeck: card.originDeck ?? null } : {}),
        english, indonesian, photos: draft.photos,
      }, { existing: card, preserveRound: fromStudy });
      if (editor === context) closeCapture();
      setMessage(card ? "Card updated." : saved.message);
    } catch (error) {
      if (editor === context) element("capture-status").textContent = error.message;
      else setMessage(error.message);
    } finally {
      button.disabled = deleteFromEditor.disabled = back.disabled = false;
    }
  });
  cancelDelete.addEventListener("click", () => deleteDialog.close());
  deleteDialog.addEventListener("cancel", event => {
    if (confirmDelete.disabled) event.preventDefault();
  });
  element("delete-card-form").addEventListener("submit", async event => {
    event.preventDefault();
    if (!cardToDelete || !deleteDialog.open || confirmDelete.disabled) return;
    const card = cardToDelete;
    const context = editor?.card?.id === card.id ? editor : null;
    confirmDelete.disabled = cancelDelete.disabled = true;
    try {
      await store.change(latest => {
        const current = latest.cards.find(item => item.id === card.id);
        if (current && (current.deck !== card.deck || current.english !== card.english ||
            current.indonesian !== card.indonesian)) {
          throw new Error("This card was edited in another window. Refresh the page and check it before deleting.");
        }
        return { ...latest, cards: latest.cards.filter(item => item.id !== card.id) };
      }, { preserveRound: context?.fromStudy });
      deleteDialog.close();
      if (currentView() === "capture" && editor === context) closeCapture();
      setMessage("Card deleted.");
      if (currentView() === "library") element("library-title").focus({ preventScroll: true });
    } catch (error) {
      element("delete-card-error").textContent = error.message;
    } finally {
      confirmDelete.disabled = cancelDelete.disabled = false;
    }
  });
  async function returnCard(id) {
    const snapshot = store.data.cards.find(item => item.id === id);
    if (!snapshot || snapshot.deck !== reviewDeckId) return;
    let outcome;
    await store.change(latest => {
      outcome = returnCardFromReview(latest, id);
      return outcome.collection;
    }, { preserveRound: true });
    const destination = nameOf(outcome?.card?.deck);
    const note = outcome?.lostOrigin
      ? "Original deck was deleted, so this card moved to Unassigned."
      : `Returned to ${destination}.`;
    setMessage(note, {
      undo: async () => {
        await store.change(latest => restoreCardPlacement(latest, {
          id: snapshot.id,
          deck: snapshot.deck,
          originDeck: snapshot.originDeck ?? null,
        }).collection, { preserveRound: true });
        setMessage("Kept in Review.");
      },
    });
  }

  element("editor-speak").addEventListener("click", () => {
    speaker?.speak(element("id-text").value);
  });

  function practiceFromDeck(id) {
    const cards = results;
    let index = cards.findIndex(card => card.id === id);
    if (index < 0) return;
    practice(cards[index], {
      availability: () => ({ previous: index > 0, next: index < cards.length - 1 }),
      move(offset) {
        const next = cards[index + offset];
        if (next) index += offset;
        return next;
      },
    });
  }

  element("library-cards").addEventListener("click", event => {
    const action = event.target.closest("[data-practice-card], [data-edit], [data-move-card], [data-delete-card], [data-return-card]")?.dataset;
    if (action?.practiceCard) practiceFromDeck(action.practiceCard);
    if (action?.edit) editCard(action.edit);
    if (action?.moveCard) openMoveCard(action.moveCard);
    if (action?.deleteCard) requestDelete(action.deleteCard);
    if (action?.returnCard) returnCard(action.returnCard).catch(error => setMessage(error.message));
  });
  element("library-cards").addEventListener("change", event => {
    const id = event.target.dataset.selectCard;
    if (!id) return;
    if (event.target.checked) selection.add(id);
    else selection.delete(id);
    updateSelection();
  });
  element("select-all").addEventListener("click", () => {
    for (const card of results) selection.add(card.id);
    renderLibrary();
  });
  element("deselect-all").addEventListener("click", () => { selection.clear(); renderLibrary(); });
  for (const [id, event] of [["card-search", "input"], ["only-review", "change"], ["card-search-scope", "change"], ["deck-sort", "change"]]) {
    element(id).addEventListener(event, () => { limit = 50; renderLibrary(); });
  }
  element("show-more").addEventListener("click", () => { limit += 50; renderLibrary(); });
  element("export-cards").addEventListener("click", saveBackup);
  element("export-excel").addEventListener("click", () => exportList("xlsx"));
  element("export-pdf").addEventListener("click", () => exportList("pdf"));
  element("import-first").addEventListener("click", openImport);
  element("import-open").addEventListener("click", openImport);
  element("import-start").addEventListener("click", async () => {
    const button = element("import-start");
    const input = element("card-file").files[0];
    const output = element("import-result");
    button.disabled = true;
    try {
      if (!input) throw new Error("Choose a JSON or CSV file.");
      if (input.size > 55 * 1024 * 1024) throw new Error("Choose a card file under 55 MB.");
      const imported = readPack(await input.text());
      if (!imported.cards.length && !imported.decks.length) throw new Error("This file contains no cards or decks.");
      await store.change(latest => combineCollections(latest, imported, imported.legacy));
      importDialog.close();
      setMessage("Imported " + count(imported.decks.length, "deck") + " and " + count(imported.cards.length, "card") + ".");
    } catch (error) {
      output.textContent = error instanceof SyntaxError ? "This JSON file could not be read." : error.message;
      output.classList.add("error");
      output.hidden = false;
    } finally {
      button.disabled = false;
    }
  });

  function leaveCapture() {
    scanner.stop();
    fillPhotos({});
    editor = null;
  }

  return { renderDecks, renderLibrary, refresh, openCollection, editCard, openAddWord, openMoveCard, leaveCapture, nameOf,
    get addingWord() { return addWordDialog.open; },
    get movingCard() { return moveDialog.open; },
    get editingFromStudy() { return !!editor?.fromStudy; },
    get deckOpen() { return !!activeDeck; },
  };
}
