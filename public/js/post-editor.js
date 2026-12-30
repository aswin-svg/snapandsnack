(() => {
  const backupKey = editorId => 'snapandsnacks:editor:' + editorId;

  function readBackup(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  }

  const saved = document.querySelector('[data-editor-saved]');
  if (saved?.dataset.revision) {
    const key = backupKey(saved.dataset.editorSaved);
    if (readBackup(key)?.revision === saved.dataset.revision) {
      try { localStorage.removeItem(key); } catch {}
    }
  }

  const form = document.getElementById('post-form');
  if (!form) return;

  const key = backupKey(form.dataset.editorId);
  const names = ['title', 'category', 'tags', 'metaTitle', 'metaDescription', 'content', 'galleryCover'];
  const schedule = form.elements.namedItem('scheduledAt');
  if (schedule) names.push('scheduledAt');
  const fields = () => Object.fromEntries(names.map(name => [name, form.elements.namedItem(name).value]));
  const initial = JSON.stringify(fields());
  const status = document.getElementById('editor-save-status');
  const recovery = document.getElementById('editor-recovery');
  const featured = document.getElementById('featured-image');
  const image = document.getElementById('editor-share-image');
  const originalImage = image.getAttribute('src');
  const featureStatus = document.getElementById('featured-image-status');
  const revisionField = form.elements.namedItem('backupRevision');
  const wordCount = document.getElementById('editor-word-count');
  const localTime = timestamp => new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const stored = readBackup(key);
  let pending = stored?.fields && typeof stored.revision === 'string' && Number.isFinite(stored.timestamp) ? stored : null;
  let lastBackup = '';
  let timer;

  const content = form.elements.namedItem('content');
  const upload = document.getElementById('inline-img-input');
  const replaceUpload = document.getElementById('inline-photo-replacement');
  const photoPanel = document.getElementById('inline-photo-panel');
  const photoList = document.getElementById('inline-photo-list');
  const photoStatus = document.getElementById('inline-photo-status');
  const fileInputs = document.getElementById('inline-img-inputs');
  const queuedPhotos = new Map();
  const imageTags = () => Array.from(content.value.matchAll(/\[image:([^\]\r\n]+)\]/g));
  let photoCounter = 0;
  let photoSignature;
  let replaceIndex;

  function renderPhotos() {
    const tags = imageTags();
    const signature = JSON.stringify(tags.map(match => match[0]));
    if (signature === photoSignature) return;
    photoSignature = signature;
    photoPanel.hidden = tags.length === 0;
    photoList.replaceChildren();
    tags.forEach((match, index) => {
      const source = match[1].trim();
      const queued = queuedPhotos.get(source);
      const row = document.createElement('div');
      row.className = 'inline-photo-row';
      const thumb = document.createElement('img');
      thumb.alt = '';
      if (queued) {
        thumb.dataset.queuedPhoto = source;
        if (queued.preview) thumb.src = queued.preview;
      } else if (/^https?:\/\//i.test(source) || /^\/(?!\/)/.test(source)) {
        thumb.src = source;
      }
      if (queued || thumb.hasAttribute('src')) row.appendChild(thumb);
      const label = document.createElement('span');
      label.textContent = 'Photo ' + (index + 1) + (queued ? ' · Ready to save' : '');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-outline btn-sm';
      button.textContent = 'Replace photo';
      button.setAttribute('aria-label', 'Replace photo ' + (index + 1));
      button.addEventListener('click', () => {
        replaceIndex = index;
        replaceUpload.click();
      });
      row.append(label, button);
      photoList.appendChild(row);
    });
  }

  function queuePhoto(input, index) {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 10 * 1024 * 1024) {
      photoStatus.textContent = 'Choose a JPG, PNG, or WebP photo up to 10 MB.';
      return;
    }

    const target = index === undefined ? null : imageTags()[index];
    if (index !== undefined && !target) return;
    const start = target ? target.index : content.selectionStart;
    const end = target ? start + target[0].length : start;
    let field;
    do {
      field = 'inline_image_' + ++photoCounter;
    } while (content.value.includes(field));
    const tag = '[image:' + field + ']';
    const text = target ? tag : '\n' + tag + '\n';
    if (content.value.length - (end - start) + text.length > content.maxLength) {
      photoStatus.textContent = 'This story is too long to add another photo.';
      return;
    }

    const hiddenInput = document.createElement('input');
    hiddenInput.type = 'file';
    hiddenInput.name = field;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    hiddenInput.files = transfer.files;
    fileInputs.appendChild(hiddenInput);
    const previous = target && queuedPhotos.get(target[1].trim());
    const photo = { fallback: previous ? previous.fallback : target?.[0] || '' };
    queuedPhotos.set(field, photo);
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      photo.preview = reader.result;
      for (const thumb of photoList.querySelectorAll('img[data-queued-photo="' + field + '"]')) {
        thumb.src = photo.preview;
      }
    });
    reader.readAsDataURL(file);
    content.setRangeText(text, start, end, 'end');
    content.dispatchEvent(new Event('input', { bubbles: true }));
    photoStatus.textContent = target
      ? 'Photo ' + (index + 1) + ' will be replaced when you save.'
      : 'Photo added. Save the post to upload it.';
    if (target) photoList.children[index].querySelector('button').focus();
    else content.focus();
  }

  upload.addEventListener('change', () => queuePhoto(upload));
  replaceUpload.addEventListener('change', () => queuePhoto(replaceUpload, replaceIndex));

  const coverField = form.elements.namedItem('galleryCover');
  const gallery = document.getElementById('editor-gallery');
  const search = document.getElementById('editor-gallery-search');
  const galleryGrid = document.getElementById('editor-gallery-grid');
  const galleryStatus = document.getElementById('editor-gallery-status');
  const preview = document.getElementById('editor-preview');
  const previewFrame = document.getElementById('editor-preview-frame');
  const previewStatus = document.getElementById('editor-preview-status');
  const mobile = document.getElementById('preview-mobile');
  const desktop = document.getElementById('preview-desktop');
  let galleryPhotos;
  let pickCover;
  let previewRequest;

  function gallerySource(src) {
    return typeof src === 'string' && !/[\]\r\n]/.test(src) &&
      (/^https?:\/\//i.test(src) || /^\/(?!\/)/.test(src));
  }

  async function loadGallery() {
    if (!galleryPhotos) {
      const response = await fetch('/admin/editor/gallery');
      if (!response.ok || response.redirected) throw new Error('Could not load gallery photos.');
      galleryPhotos = (await response.json()).filter(photo => gallerySource(photo.src));
    }
    return galleryPhotos;
  }

  function renderGallery() {
    const term = search.value.trim().toLowerCase();
    const results = (galleryPhotos || []).filter(photo => photo.label.toLowerCase().includes(term));
    galleryStatus.textContent = results.length ? '' : 'No matching photos.';
    galleryGrid.replaceChildren();
    for (const photo of results) {
      const button = document.createElement('button');
      button.className = 'btn btn-outline btn-sm';
      button.type = 'button';
      const thumbnail = document.createElement('img');
      thumbnail.src = photo.src;
      thumbnail.loading = 'lazy';
      thumbnail.alt = '';
      const label = document.createElement('span');
      label.textContent = photo.label;
      button.append(thumbnail, label);
      button.addEventListener('click', () => {
        if (pickCover) {
          featured.value = '';
          coverField.value = String(photo.id);
          image.src = photo.src;
          featureStatus.textContent = 'Gallery cover selected. Save to apply it.';
          scheduleBackup();
        } else {
          const tag = '\n[image:' + photo.src + ']\n';
          const cursor = content.selectionStart;
          if (content.value.length + tag.length > content.maxLength) {
            galleryStatus.textContent = 'This story is too long to add another photo.';
            return;
          }
          content.setRangeText(tag, cursor, cursor, 'end');
          content.dispatchEvent(new Event('input', { bubbles: true }));
        }
        gallery.close();
        if (!pickCover) content.focus();
      });
      galleryGrid.appendChild(button);
    }
  }

  async function openGallery(forCover) {
    pickCover = forCover;
    search.value = '';
    galleryGrid.replaceChildren();
    galleryStatus.textContent = 'Loading gallery…';
    gallery.showModal();
    try {
      await loadGallery();
      renderGallery();
      if (gallery.open) search.focus();
    } catch {
      galleryStatus.textContent = 'Could not load the gallery. Close this window and try again.';
    }
  }

  function setPreviewSize(isMobile) {
    previewFrame.classList.toggle('preview-mobile', isMobile);
    mobile.setAttribute('aria-pressed', String(isMobile));
    desktop.setAttribute('aria-pressed', String(!isMobile));
  }

  async function openPreview() {
    preview.showModal();
    previewFrame.hidden = true;
    previewStatus.textContent = 'Preparing preview…';
    const request = new AbortController();
    previewRequest = request;
    const values = fields();
    const cover = image.getAttribute('src');
    try {
      const csrf = new URL(form.getAttribute('action'), document.baseURI).searchParams.get('_csrf');
      const response = await fetch('/admin/editor/preview?_csrf=' + encodeURIComponent(csrf), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: values.content }),
        signal: request.signal
      });
      if (!response.ok || response.redirected) throw new Error('Preview unavailable');
      const { html } = await response.json();
      if (request.signal.aborted || !preview.open) return;
      const doc = document.implementation.createHTMLDocument('Unsaved post preview');
      const stylesheet = doc.createElement('link');
      stylesheet.rel = 'stylesheet';
      stylesheet.href = new URL('/css/style.css?v=focus-and-motion', document.baseURI).href;
      doc.head.appendChild(stylesheet);
      const previewStyles = doc.createElement('style');
      previewStyles.textContent = '@media (max-width: 600px) { .post-lead .post-hero-img { height: clamp(180px, 56vw, 240px); min-height: 0; object-fit: cover; } }';
      doc.head.appendChild(previewStyles);
      const main = doc.createElement('main');
      main.className = 'post-layout-container magazine-wrap';
      main.innerHTML = '<div class="post-main"><div class="post-lead"><header class="post-header"><p class="magazine-kicker"></p><h1></h1><p class="magazine-dek"></p></header></div><div class="post-reading"><div class="post-body"></div></div></div>';
      main.querySelector('.magazine-kicker').textContent = values.category;
      main.querySelector('h1').textContent = values.title.trim() || 'Untitled post';
      main.querySelector('.magazine-dek').textContent = values.metaDescription;
      if (featured.files.length || coverField.value || originalImage !== '/logo.png') {
        const hero = doc.createElement('img');
        hero.className = 'post-hero-img';
        hero.src = cover;
        hero.alt = '';
        main.querySelector('.post-lead').appendChild(hero);
      }
      main.querySelector('.post-body').innerHTML = html;
      for (const inline of main.querySelectorAll('.inline-post-img')) {
        const pendingPhoto = queuedPhotos.get(inline.getAttribute('src'));
        if (pendingPhoto?.preview) {
          inline.src = pendingPhoto.preview;
          inline.removeAttribute('srcset');
        }
      }
      doc.body.appendChild(main);
      previewFrame.srcdoc = '<!doctype html>' + doc.documentElement.outerHTML;
      previewFrame.hidden = false;
      previewStatus.textContent = '';
    } catch {
      if (!request.signal.aborted) previewStatus.textContent = 'Could not load the preview. Close it and try again.';
    }
  }

  search.addEventListener('input', renderGallery);
  document.getElementById('gallery-inline').addEventListener('click', () => openGallery(false));
  document.getElementById('gallery-cover').addEventListener('click', () => openGallery(true));
  document.getElementById('open-editor-preview').addEventListener('click', openPreview);
  preview.addEventListener('close', () => previewRequest?.abort());
  mobile.addEventListener('click', () => setPreviewSize(true));
  desktop.addEventListener('click', () => setPreviewSize(false));

  function updateShareText() {
    const values = fields();
    const words = values.content.replace(/\[image:[^\]]+\]/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    wordCount.textContent = words.toLocaleString() + (words === 1 ? ' word' : ' words');
    document.getElementById('editor-share-title').textContent = values.metaTitle.trim() || values.title.trim() || 'Post title';
    document.getElementById('editor-share-description').textContent = values.metaDescription.trim() ||
      values.content.trim().slice(0, 150).replace(/\n/g, ' ');
  }

  function saveBackup() {
    clearTimeout(timer);
    if (pending) return;
    const values = fields();
    const hasFiles = featured.files.length > 0 || imageTags().some(match => queuedPhotos.has(match[1].trim()));
    values.content = values.content.replace(/\[image:\s*(inline_image_\d+)\s*\]/g, (tag, field) =>
      queuedPhotos.get(field)?.fallback ?? tag);
    if (!hasFiles && JSON.stringify(values) === initial && !lastBackup) return;
    const snapshot = JSON.stringify({ fields: values, hasFiles });
    if (snapshot === lastBackup) return;
    const timestamp = Date.now();
    const revision = globalThis.crypto?.randomUUID?.() || timestamp + '-' + Math.random().toString(36).slice(2);
    try {
      localStorage.setItem(key, JSON.stringify({ fields: values, hasFiles, timestamp, revision }));
      lastBackup = snapshot;
      revisionField.value = revision;
      status.textContent = 'Text backed up in this browser at ' + localTime(timestamp) + '. Save to update the site.';
    } catch {
      status.textContent = 'Browser backup unavailable. Use Save as draft to keep your changes.';
    }
  }

  function scheduleBackup() {
    if (pending) return;
    clearTimeout(timer);
    status.textContent = 'Backing up text in this browser…';
    timer = setTimeout(saveBackup, 400);
  }

  if (pending && JSON.stringify(pending.fields) === initial && !pending.hasFiles) {
    try { localStorage.removeItem(key); } catch {}
    pending = null;
  }
  if (pending) {
    document.getElementById('editor-recovery-message').textContent =
      'This browser has unsaved text from ' + localTime(pending.timestamp) + '. Restore it or discard the backup to start editing.';
    recovery.hidden = false;
    status.textContent = 'Choose what to do with the browser backup.';
  }
  document.getElementById('editor-restore').addEventListener('click', () => {
    if (!pending) return;
    const backup = pending;
    for (const name of names) {
      if (typeof backup.fields[name] !== 'string') continue;
      form.elements.namedItem(name).value = name === 'content' && backup.hasFiles
        ? backup.fields[name].replace(/\[image:\s*inline_image_\d+\]/g, '')
        : backup.fields[name];
    }
    if (coverField.value) {
      const selected = coverField.value;
      loadGallery().then(photos => {
        if (coverField.value !== selected) return;
        const photo = photos.find(item => String(item.id) === selected);
        if (photo) image.src = photo.src;
        featureStatus.textContent = photo ? 'Gallery cover restored. Save to apply it.' : 'Choose a new gallery cover.';
      }).catch(() => { featureStatus.textContent = 'The gallery cover preview could not be loaded.'; });
    }
    revisionField.value = backup.revision;
    pending = null;
    recovery.hidden = true;
    updateShareText();
    renderPhotos();
    saveBackup();
    if (backup.hasFiles) {
      status.textContent = 'Text restored. Reattach any photos that were selected before you left.';
    }
    form.elements.namedItem('title').focus();
  });
  document.getElementById('editor-discard').addEventListener('click', () => {
    if (readBackup(key)?.revision === pending?.revision) {
      try { localStorage.removeItem(key); } catch {}
    }
    pending = null;
    recovery.hidden = true;
    status.textContent = 'Browser backup discarded.';
    saveBackup();
    form.elements.namedItem('title').focus();
  });

  featured.addEventListener('change', () => {
    const file = featured.files[0];
    image.src = originalImage;
    featureStatus.textContent = '';
    if (!file) return;
    coverField.value = '';
    featureStatus.textContent = file.name + ' will be uploaded when you save.';
    const reader = new FileReader();
    reader.addEventListener('load', () => {
      if (featured.files[0] === file) image.src = reader.result;
    });
    reader.readAsDataURL(file);
  });
  form.addEventListener('input', event => {
    if (event.target === content) renderPhotos();
    updateShareText();
    scheduleBackup();
  });
  form.addEventListener('change', scheduleBackup);
  form.addEventListener('submit', event => {
    if (event.submitter?.value === 'schedule') {
      const scheduled = Date.parse(schedule.value + '+05:45');
      schedule.setCustomValidity(Number.isFinite(scheduled) && scheduled > Date.now()
        ? '' : 'Choose a future date and time in Nepal time.');
      if (!schedule.reportValidity()) {
        event.preventDefault();
        schedule.setCustomValidity('');
        return;
      }
    }
    if (pending) {
      event.preventDefault();
      document.getElementById('editor-restore').focus();
      return;
    }
    saveBackup();
    const usedFields = new Set(imageTags().map(match => match[1].trim()));
    for (const input of fileInputs.children) input.disabled = !usedFields.has(input.name);
  });
  window.addEventListener('pagehide', saveBackup);
  updateShareText();
  renderPhotos();
})();
