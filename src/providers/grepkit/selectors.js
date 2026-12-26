/**
 * Verified DOM selectors for logged-out https://grepkit.com/ (GrepKit AI)
 */
export const GREPKIT_URL = 'https://grepkit.com/';

export const SELECTORS = {
  promptInput: [
    'textarea#gk-in',
    '#gk-in'
  ],

  fileInput: [
    'form input[type="file"]',
    'input[type="file"]'
  ],

  sendButton: [
    'form button[type="submit"][aria-label="Send"]',
    'button[type="submit"][aria-label="Send"]'
  ],

  stopButton: [
    'button[aria-label*="Stop" i]'
  ],

  replyCompleteIndicator: [
    'div[id^="gk-a"] button[aria-label="Copy"]',
    '#gk-a1 button[aria-label="Copy"]'
  ],

  assistantMessage: [
    'div[id^="gk-a"] .gk-body',
    '#gk-a1 .gk-body',
    '.gk-body'
  ]
};
