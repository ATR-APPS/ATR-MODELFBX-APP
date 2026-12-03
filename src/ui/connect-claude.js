import { checkClaude, connectionPermission } from '../claude.js';
import { t } from '../i18n.js';
import { $ } from '../utils.js';

const INTERVAL = 2000;
// Without the connector the request fails before this; when it takes longer, the browser is asking the person
const ASKING = 3500;

// Steps to connect the published web with Claude Code. It closes by itself when the connector answers
export function createConnect({ onStatus }) {
  const dialog = $('connect-dialog');
  const status = $('connect-status');
  let timer = 0;
  let pending = false;

  const show = (key) => {
    status.dataset.i18n = key;
    status.textContent = t(key);
  };

  async function check() {
    const asking = setTimeout(async () => {
      if (await connectionPermission() === 'prompt' && pending) show('connect.allow');
    }, ASKING);
    pending = true;
    const result = await checkClaude();
    pending = false;
    clearTimeout(asking);
    const blocked = result === 'off' && await connectionPermission() === 'denied';
    if (!dialog.open) return;
    onStatus(result);
    if (result === 'ready') {
      dialog.close();
      return;
    }
    show(result === 'missing' ? 'connect.missing' : blocked ? 'connect.blocked' : 'connect.waiting');
    timer = setTimeout(check, INTERVAL);
  }

  $('connect-download').href = `${import.meta.env.BASE_URL}connect-claude.cmd`;
  $('connect-close').onclick = () => dialog.close();
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => clearTimeout(timer));

  return () => {
    show('connect.waiting');
    dialog.showModal();
    clearTimeout(timer);
    if (!pending) check();
  };
}
