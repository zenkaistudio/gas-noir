/* A picked picture becomes a flyer we can send: the whole picture, 1080 px wide at most, a JPEG under 700 KB.
   Saving it again also drops what a phone writes into a photo, like where it was taken. Started from makePhoto in creators/form.js. */
(function (root) {
  'use strict';
  const IN_MAX = 30 * 1024 * 1024, OUT_MAX = 700 * 1024, WIDE = 1080, TALL = 1920;

  async function decode(file) {
    if (root.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* an <img> can sometimes read it */ }
    }
    const img = new Image(), src = URL.createObjectURL(file);
    try { img.src = src; await img.decode(); return img; } finally { URL.revokeObjectURL(src); }
  }

  /* File in, JPEG Blob out. Throws when it can't be read. `env` lets the tests stand in for the browser. */
  async function makeFlyer(file, env) {
    if (!file || !file.size || file.size > IN_MAX || (file.type && !/^image\//i.test(file.type))) throw new Error('file');
    const img = await (env ? env.decode : decode)(file), w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    const by = Math.min(1, WIDE / w, TALL / h), canvas = env ? env.canvas() : document.createElement('canvas');
    canvas.width = Math.round(w * by);
    canvas.height = Math.round(h * by);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';                                               // a see-through picture turns white, not black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.75, 0.65, 0.55, 0.45, 0.35]) {
      const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', quality));
      if (blob && blob.type === 'image/jpeg' && blob.size && blob.size <= OUT_MAX) return blob;
    }
    throw new Error('size');
  }

  const base64 = (blob) => new Promise((done, no) => {
    const r = new FileReader();
    r.onload = () => done(r.result.split(',')[1]);
    r.onerror = no;
    r.readAsDataURL(blob);
  });

  /* The flyer field on the submit page and the review page. `value` is the new picture as base64, `old` the address of the one we already have,
     and `ready` waits for a picture that's still being made. */
  function flyerField(box, changed) {
    const input = box.querySelector('input'), img = box.querySelector('img'), off = box.querySelector('button'), say = box.querySelector('[role=status]');
    const field = { value: null, old: null, ready: Promise.resolve(), set(b) {
      const src = b ? 'data:image/jpeg;base64,' + b : field.old;
      field.value = b;
      off.hidden = !b;
      img.hidden = !src;
      if (src) img.src = src;
    } };
    input.addEventListener('change', () => {
      if (!input.files[0]) return;
      say.textContent = 'Getting it ready.';
      field.ready = makeFlyer(input.files[0]).then(base64).then(
        (b) => { field.set(b); say.textContent = 'Added.'; },
        () => { field.set(null); say.textContent = 'That picture didn\u2019t work. Try a JPEG, or a screenshot of it.'; },
      ).then(() => { input.value = ''; changed(field.value); });
    });
    off.addEventListener('click', () => { field.set(null); say.textContent = 'Removed.'; input.focus(); changed(null); });
    return field;
  }

  root.GNDPhoto = { makeFlyer, flyerField };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.GNDPhoto;
})(typeof window !== 'undefined' ? window : globalThis);
