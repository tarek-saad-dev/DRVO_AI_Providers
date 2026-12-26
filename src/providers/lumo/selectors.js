/**
 * Verified DOM selectors for logged-out https://lumo.proton.me/ (Proton Lumo)
 */
export const LUMO_URL = 'https://lumo.proton.me/';

export const SELECTORS = {
  promptInput: [
    'div.composer-text-wrapper > textarea.composer',
    'textarea.composer[placeholder="Ask anything…"]',
    'textarea.composer'
  ],

  fileInput: [
    'div.composer-toolbar input[type="file"]',
    'input[type="file"]'
  ],

  sendButton: [
    'button.composer-submit-button__action'
  ],

  stopButton: [
    'button:has(img[alt="Stop generating"])',
    'button[aria-label="Stop generating"]'
  ],

  replyCompleteIndicator: [
    '.assistant-msg-container .action-toolbar button[aria-label="Copy"]:not([disabled])'
  ],

  assistantMessage: [
    'div.assistant-msg-container .progressive-markdown-content.markdown-rendering',
    'div.assistant-msg-container .markdown-rendering',
    'div.assistant-msg-container'
  ]
};
