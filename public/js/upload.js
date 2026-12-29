import { h, api, toast, size } from './ui.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function uploadFile(file, kind, onProgress) {
  const u = await api('POST', '/uploads', { name: file.name, size: file.size, kind, rights: true });
  let offset = u.received, failures = 0;
  while (offset < file.size) {
    try {
      const sent = offset;
      offset = await new Promise((resolve, reject) => {
        const x = new XMLHttpRequest();
        x.open('PUT', `/api/uploads/${u.id}?offset=${sent}`);
        x.setRequestHeader('x-requested-with', 'clipmaster');
        x.setRequestHeader('content-type', 'application/octet-stream');
        x.upload.onprogress = e => onProgress((sent + e.loaded) / file.size);
        x.onload = () => {
          let d = {};
          try { d = JSON.parse(x.responseText); } catch {}
          if (x.status === 200 || (x.status === 409 && d.received !== undefined)) resolve(d.received);
          else reject(new Error(d.error || `Upload failed (${x.status})`));
        };
        x.onerror = () => reject(new Error('Connection lost'));
        x.send(file.slice(sent, sent + u.chunk));
      });
      failures = 0;
    } catch (e) {
      if (++failures > 5) throw new Error(e.message + '. Choose the same file again to resume.');
      await sleep(failures * 2000);
    }
  }
  onProgress(1);
  return (await api('POST', `/uploads/${u.id}/complete`, {})).id;
}

// Small "add a file" control used for music, intro/outro and images.
export function filePicker(label, accept, kind, done) {
  const input = h('input', { type: 'file', accept, hidden: true });
  const button = h('button.small', { type: 'button', onclick: () => input.click() }, label);
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    if (!confirm('Do you own this file or have permission to use it?')) { input.value = ''; return; }
    button.disabled = true;
    try { await done(await uploadFile(file, kind, p => { button.textContent = `Uploading ${Math.round(p * 100)}%`; })); }
    catch (e) { toast(e.message, true); }
    button.disabled = false; button.textContent = label; input.value = '';
  });
  return h('span', {}, button, input);
}

export function uploadPanel(onDone) {
  const rights = h('input', { type: 'checkbox' });
  const list = h('div');
  const input = h('input', { type: 'file', accept: 'video/mp4,video/quicktime,.mp4,.mov,.m4v', multiple: true, hidden: true });
  const need = () => rights.checked || (toast('Tick the permission box first', true), false);
  async function add(files) {
    if (!need()) return;
    for (const file of files) {
      const bar = h('i', { style: 'width:0' }), label = h('div.muted', {}, 'Starting…');
      list.append(h('div', {}, h('b', {}, file.name), h('span.muted', {}, ' · ' + size(file.size)), h('div.bar', {}, bar), label));
      try {
        await uploadFile(file, 'video', p => { bar.style.width = p * 100 + '%'; label.textContent = `Uploading ${Math.round(p * 100)}%`; });
        label.textContent = 'Uploaded. Processing now.';
        onDone();
      } catch (e) { label.textContent = e.message; label.className = 'error'; }
    }
  }
  input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
  const drop = h('div.drop', {
    tabindex: 0, role: 'button', onclick: () => need() && input.click(), onkeydown: e => e.key === 'Enter' && need() && input.click(),
    ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'),
    ondrop: e => { e.preventDefault(); drop.classList.remove('over'); add([...e.dataTransfer.files]); }
  }, h('h3', {}, 'Drop a video here, or tap to choose'), h('div.muted', {}, 'MP4 or MOV · large files upload in parts and resume if interrupted'));
  const url = h('input', { type: 'url', placeholder: 'https://… direct link to your own video file' });
  return h('div.card', {},
    h('label.check', {}, rights, 'I own these videos or have permission to use them.'), drop, input, list,
    h('label', {}, 'Or import from a direct file link (your server, cloud storage)'),
    h('div.row', { style: 'flex-wrap:nowrap' }, url, h('button', {
      type: 'button', onclick: async () => {
        if (!need()) return;
        try { await api('POST', '/imports', { url: url.value, rights: true }); url.value = ''; onDone(); }
        catch (e) { toast(e.message, true); }
      }
    }, 'Import')));
}
