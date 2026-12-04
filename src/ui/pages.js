import { t } from '../i18n.js';
import { $ } from '../utils.js';

// "Image to 3D", "My models" and "Place in the game" cover the work area, which stays behind as it was
const PAGES = { create: ['pb-page', 'parts-open', 'parts.open'], library: ['lib-page', 'lib-open', 'library.title'], hold: ['hold-page', 'hold-open', 'hold.title'], gta: ['gta-page', 'gta-open', 'gta.title'] };

let current = 'work';
let locked = false;
const listeners = new Set();

export const onPageChange = (listener) => listeners.add(listener);

export const isPage = (name) => current === name;

// Without a name, it goes back to the model
export function showPage(name = 'work') {
  if (locked && name !== current) return false;
  current = name;
  for (const [key, [page, button]] of Object.entries(PAGES)) {
    $(page).hidden = key !== name;
    if (key === name) $(button).setAttribute('aria-current', 'page');
    else $(button).removeAttribute('aria-current');
  }
  $('menu-model').hidden = name === 'work' || !$('work').classList.contains('has-model');
  const label = $('menu-label');
  label.dataset.i18n = PAGES[name]?.[2] || 'nav.menu';
  label.textContent = t(label.dataset.i18n);
  document.querySelector('main').inert = name !== 'work';
  if (name !== 'work') $(PAGES[name][0]).focus({ preventScroll: true });
  for (const listener of listeners) listener(name);
  return true;
}

// While Claude works, the page cannot change
export function lockPage(value) {
  locked = value;
  for (const button of document.querySelectorAll('.top-nav button, .brand')) button.disabled = value;
}

for (const button of [document.querySelector('.brand'), $('menu-model')]) button.addEventListener('click', () => showPage());
const menu = $('menu');
const menuButton = $('menu-open');
function toggleMenu(open) {
  $('menu-list').hidden = !open;
  menuButton.setAttribute('aria-expanded', open);
}
menuButton.addEventListener('click', () => toggleMenu($('menu-list').hidden));
$('menu-list').addEventListener('click', () => toggleMenu(false));
document.addEventListener('pointerdown', (event) => { if (!menu.contains(event.target)) toggleMenu(false); });
menu.addEventListener('focusout', (event) => { if (event.relatedTarget && !menu.contains(event.relatedTarget)) toggleMenu(false); });
// Escape closes the menu before the page
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || $('menu-list').hidden) return;
  event.preventDefault();
  toggleMenu(false);
  menuButton.focus();
});
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || current === 'work' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  showPage();
});
new ResizeObserver(([entry]) => {
  document.documentElement.style.setProperty('--topbar', `${entry.target.getBoundingClientRect().height}px`);
}).observe(document.querySelector('.topbar'));
