'use strict';
// Keyboard shortcuts, read from every page, the sidebar and the command bar,
// so they work wherever the focus is. Returns a command name or null.

function shortcutFor(input) {
  if (!input || input.type !== 'keyDown') return null;
  const key = String(input.key || '').toLowerCase();
  const ctrl = !!(input.control || input.meta);
  const { shift, alt } = input;

  if (ctrl && shift && !alt) {
    if (key === 't') return 'reopenClosed';
    if (key === 'c') return 'copyUrl';
    if (key === 's') return 'toggleSplit';
    if (key === 'tab') return 'prevTab';
    if (key === 'n') return 'newSpace';
    if (key === 'i') return 'devTools';
    return null;
  }
  if (ctrl && !shift && !alt) {
    if (/^[1-9]$/.test(key)) return 'space' + key;
    switch (key) {
      case 't': return 'newTab';
      case 'l': return 'editUrl';
      case 'k': return 'newTab';
      case 'w': return 'closeTab';
      case 'd': return 'togglePin';
      case 's': return 'toggleSidebar';
      case 'r': return 'reload';
      case 'f': return 'find';
      case ' ': return 'lastSpace';
      case 'tab': return 'nextTab';
      case 'pagedown': return 'nextTab';
      case 'pageup': return 'prevTab';
      case '+': case '=': return 'zoomIn';
      case '-': return 'zoomOut';
      case '0': return 'zoomReset';
      default: return null;
    }
  }
  if (alt && !ctrl && !shift) {
    // As in Dot, Alt and a number goes somewhere: here, to that space.
    if (/^[1-9]$/.test(key)) return 'space' + key;
    if (key === 'arrowleft') return 'back';
    if (key === 'arrowright') return 'forward';
    return null;
  }
  if (!ctrl && !alt) {
    if (key === 'f5') return 'reload';
    if (key === 'f12') return 'devTools';
    if (key === 'f11') return 'fullscreen';
    if (key === 'browserback') return 'back';
    if (key === 'browserforward') return 'forward';
  }
  return null;
}

module.exports = { shortcutFor };
