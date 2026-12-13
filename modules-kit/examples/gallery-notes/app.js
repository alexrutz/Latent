/* Gallery notes: a note per run, kept in the module's own storage. */
(async function () {
  const context = await latent.ready();
  const notes = (await latent.storage.get('notes')) || {};
  const runs = document.getElementById('runs');
  const more = document.getElementById('more');
  let cursor = null;

  function media(file) {
    if (!file) return document.createElement('div');
    const element = document.createElement(file.kind === 'video' ? 'video' : 'img');
    element.src = file.kind === 'video' ? file.url : file.thumbUrl;
    if (file.kind === 'video') {
      element.muted = true;
      element.preload = 'metadata';
    } else {
      // A thumbnail needs comfyllama; fall back to the file itself.
      element.onerror = () => {
        element.onerror = null;
        element.src = file.url;
      };
    }
    return element;
  }

  async function save(runId, text) {
    if (text.trim()) notes[runId] = text.trim();
    else delete notes[runId];
    await latent.storage.set('notes', notes);
    latent.ui.toast(text.trim() ? 'Note saved' : 'Note removed');
  }

  /** The run the viewer was showing, large, with its note. */
  async function showFocus(runId, file) {
    const run = await latent.gallery.get(runId);
    const box = document.getElementById('focus');
    box.className = 'card focus';
    box.innerHTML = '';
    const shown = file
      ? run.files.find((f) => f.id === file.id || f.name === file.name)
      : run.files[0];
    const big = media(shown);
    if (big.tagName === 'IMG' && shown) big.src = shown.url;
    if (big.tagName === 'VIDEO') big.controls = true;
    box.appendChild(big);
    const title = document.createElement('p');
    title.textContent = run.title || '(untitled)';
    box.appendChild(title);
    const area = document.createElement('textarea');
    area.placeholder = 'A note about this run…';
    area.value = notes[run.id] || '';
    box.appendChild(area);
    const row = document.createElement('div');
    row.className = 'row';
    const button = document.createElement('button');
    button.textContent = 'Save note';
    button.onclick = async () => {
      await save(run.id, area.value);
      render(await latent.gallery.list({ limit: 24 }), true);
    };
    row.appendChild(button);
    box.appendChild(row);
  }

  function render(page, fresh) {
    if (fresh) runs.innerHTML = '';
    cursor = page.nextCursor;
    more.hidden = !cursor;
    if (fresh && page.items.length === 0) {
      runs.innerHTML = '<p class="muted">The gallery is empty.</p>';
      return;
    }
    for (const run of page.items) {
      const tile = document.createElement('div');
      tile.className = 'run';
      tile.appendChild(media(run.files[0]));
      const title = document.createElement('p');
      title.textContent = run.title || '(untitled)';
      tile.appendChild(title);
      if (notes[run.id]) {
        const note = document.createElement('p');
        note.className = 'note';
        note.textContent = '✎ ' + notes[run.id];
        tile.appendChild(note);
      }
      tile.onclick = () => showFocus(run.id, run.files[0]);
      runs.appendChild(tile);
    }
  }

  more.onclick = async () => render(await latent.gallery.list({ limit: 24, cursor }), false);

  try {
    if (context.action === 'note' && context.run) await showFocus(context.run, context.file);
    render(await latent.gallery.list({ limit: 24 }), true);
    latent.log('Gallery notes ready,', Object.keys(notes).length, 'notes');
  } catch (error) {
    runs.innerHTML = '';
    const p = document.createElement('p');
    p.textContent = 'Could not read the gallery: ' + error.message;
    runs.appendChild(p);
    console.error(error);
  }
})();
