import { buildZip } from '../files.js';
import { readBackup, writeBackup } from '../backup.js';
import { deleteModel, getModel, listModels, renameModel } from '../history.js';
import { describeError, getLanguage, t } from '../i18n.js';
import { openBlockbench } from '../parts/bbmodel.js';
import { disposeModel } from '../parts/build.js';
import { buildServerPack, modelId } from '../parts/minecraft-pack.js';
import { $, download, formatInt } from '../utils.js';
import { showPage } from './pages.js';

const trashIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const KINDS = ['item', 'block', 'entity', 'mesh'];
const PACK_NAME_KEY = 'atr-pack-name';

// Window with the models kept in this browser: open, rename, delete and join several in one Minecraft pack
export function createModelLibrary({ onOpen, onRename, onDelete }) {
  const grid = $('lib-grid');
  const packName = $('lib-pack-name');
  const packBtn = $('lib-pack');
  const allBtn = $('lib-all');
  const progress = $('lib-progress');
  const search = $('lib-search');

  let items = [];
  let kind = 'all';
  const selected = new Set();
  let busy = false;

  packName.value = localStorage.getItem(PACK_NAME_KEY) || '';
  packName.addEventListener('change', () => localStorage.setItem(PACK_NAME_KEY, packName.value.trim()));

  const shown = () => {
    const text = search.value.trim().toLowerCase();
    return items.filter((item) => (kind === 'all' || item.kind === kind) && item.name.toLowerCase().includes(text));
  };
  const packable = () => shown().filter((item) => item.pack);
  const allSelected = (list) => list.length > 0 && list.every((item) => selected.has(item.id));

  function renderFoot() {
    const list = packable();
    $('lib-foot').hidden = !items.some((item) => item.pack);
    packBtn.textContent = t('library.pack', { count: selected.size });
    packBtn.disabled = busy || !selected.size;
    allBtn.disabled = busy || !list.length;
    allBtn.textContent = t(allSelected(list) ? 'library.none' : 'library.all');
  }

  function describe(item) {
    const parts = [t(`library.kind.${item.kind}`), t(item.kind === 'mesh' ? 'viewer.triangles' : 'viewer.cubes', { count: formatInt(item.count) })];
    if (item.animations) parts.push(t('library.animations', { count: item.animations }));
    if (item.moving) parts.push(t('library.moving'));
    if (item.particles) parts.push(t('library.particles'));
    return parts.join(' · ');
  }

  function createCard(item) {
    const card = document.createElement('li');
    card.className = 'lib-card';

    const open = Object.assign(document.createElement('button'), { type: 'button', className: 'lib-open' });
    open.setAttribute('aria-label', t('library.open', { name: item.name }));
    if (item.thumb) open.append(Object.assign(document.createElement('img'), { src: item.thumb, alt: '', loading: 'lazy' }));
    open.onclick = () => run(async () => {
      const saved = await getModel(item.id);
      if (!saved) return;
      showPage();
      await onOpen(saved);
    });

    const name = Object.assign(document.createElement('input'), { className: 'lib-name', value: item.name, maxLength: 60, title: t('library.rename') });
    name.setAttribute('aria-label', t('library.rename'));
    name.onkeydown = (event) => { if (event.key === 'Enter') name.blur(); };
    name.onchange = () => run(async () => {
      const value = name.value.trim();
      if (value) {
        await renameModel(item.id, value);
        item.name = value;
        onRename(item.id, value);
      }
      name.value = item.name;
    });

    const info = Object.assign(document.createElement('p'), { className: 'lib-info', textContent: describe(item) });
    const date = Object.assign(document.createElement('p'), {
      className: 'lib-info',
      textContent: `${t(item.opened ? 'library.opened' : 'library.created')} · ${new Date(item.updated).toLocaleString(getLanguage(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`,
    });

    const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'lib-remove', title: t('library.delete'), innerHTML: trashIcon });
    remove.setAttribute('aria-label', t('library.delete'));
    remove.onclick = () => {
      if (!confirm(t('library.confirmDelete', { name: item.name }))) return;
      run(async () => {
        await deleteModel(item.id);
        selected.delete(item.id);
        onDelete(item.id);
        await refresh();
      });
    };

    card.append(open, name, info, date, remove);
    if (item.pack) {
      const label = Object.assign(document.createElement('label'), { className: 'lib-check', title: t('library.select') });
      const check = Object.assign(document.createElement('input'), { type: 'checkbox', checked: selected.has(item.id) });
      check.setAttribute('aria-label', `${t('library.select')}: ${item.name}`);
      check.onchange = () => {
        if (check.checked) selected.add(item.id);
        else selected.delete(item.id);
        card.classList.toggle('on', check.checked);
        renderFoot();
      };
      label.append(check);
      card.append(label);
      card.classList.toggle('on', check.checked);
    }
    return card;
  }

  // Only the kinds that have models
  function renderKinds() {
    const count = (value) => items.filter((item) => item.kind === value).length;
    const kinds = KINDS.filter(count);
    if (!kinds.includes(kind)) kind = 'all';
    for (const id of ['lib-kinds', 'lib-search', 'lib-export']) $(id).hidden = !items.length;
    $('lib-kinds').replaceChildren(...['all', ...kinds].map((value) => {
      const button = Object.assign(document.createElement('button'), { type: 'button', className: value === kind ? 'on' : '' });
      button.setAttribute('aria-pressed', value === kind);
      button.append(t(`library.filter.${value}`), Object.assign(document.createElement('span'), { className: 'count', textContent: value === 'all' ? items.length : count(value) }));
      button.onclick = () => {
        kind = value;
        render();
        $('lib-kinds').querySelector('.on').focus();
      };
      return button;
    }));
  }

  function render() {
    renderKinds();
    const list = shown();
    grid.replaceChildren(...list.map(createCard));
    $('lib-empty').hidden = list.length > 0;
    $('lib-empty').textContent = t(items.length ? 'library.noResults' : 'library.empty');
    renderFoot();
  }

  async function refresh() {
    items = await listModels();
    for (const id of selected) if (!items.some((item) => item.id === id && item.pack)) selected.delete(id);
    render();
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    progress.textContent = '';
    renderFoot();
    try {
      await task();
    } catch (error) {
      console.error(error);
      progress.textContent = t('error.prefix', { message: describeError(error) });
    } finally {
      busy = false;
      renderFoot();
    }
  }

  async function downloadPack() {
    // Oldest first, so the names of repeated models do not change when a new one is added
    const chosen = items.filter((item) => selected.has(item.id)).reverse();
    const models = [];
    for (const [i, item] of chosen.entries()) {
      progress.textContent = t('library.packing', { step: i + 1, total: chosen.length });
      const { data } = await getModel(item.id);
      const { group, native } = await openBlockbench({ name: `${modelId(item.name)}.bbmodel`, bytes: new TextEncoder().encode(data.json) }, []);
      disposeModel(group);
      models.push({ name: item.name, native });
    }
    const { id, entries } = await buildServerPack(models, getLanguage(), packName.value.trim() || t('library.packDefault'));
    download(await buildZip(entries, id), `${id}.zip`);
    progress.textContent = '';
  }

  async function open() {
    if (!showPage('library')) return;
    progress.textContent = '';
    await run(refresh);
  }

  // The name is asked when downloading
  const dialog = $('pack-dialog');
  packBtn.onclick = () => {
    dialog.returnValue = '';
    dialog.showModal();
    packName.select();
  };
  $('pack-cancel').onclick = () => dialog.close();
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { if (dialog.returnValue === 'ok') run(downloadPack); });
  allBtn.onclick = () => {
    const all = packable();
    const clear = allSelected(all);
    for (const item of all) {
      if (clear) selected.delete(item.id);
      else selected.add(item.id);
    }
    render();
  };
  $('lib-export').onclick = () => run(async () => {
    progress.textContent = t('library.exporting');
    download(await writeBackup(items), `${t('library.backupFile')}.zip`);
    progress.textContent = '';
  });
  $('lib-import').onclick = () => $('lib-import-file').click();
  $('lib-import-file').onchange = ({ target }) => {
    const [file] = target.files;
    target.value = '';
    if (!file) return;
    run(async () => {
      const count = await readBackup(file);
      await refresh();
      progress.textContent = t('library.imported', { count });
    });
  };
  search.oninput = render;
  $('lib-open').onclick = open;

  renderFoot();
  return { open, refreshTranslations: render };
}
