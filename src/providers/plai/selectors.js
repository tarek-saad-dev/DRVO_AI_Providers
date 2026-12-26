/**
 * Verified DOM selectors for logged-out https://plai.chat/ (PLAI Chat)
 */
export const PLAI_URL = 'https://plai.chat/';

export const SELECTORS = {
  promptInput: [
    'textarea#chat-input',
    '#chat-input'
  ],

  fileInput: [
    '#chat-form > input[type="file"]',
    'input[type="file"]'
  ],

  sendButton: [
    'button#send-btn',
    '#send-btn'
  ],

  replyCompleteIndicator: [
    '#messages > .message:not(.user) .message-footer',
    '#messages > .message:not(.user) .copy-btn'
  ],

  assistantMessage: [
    '#messages > .message:not(.user) .message-content',
    '#messages > .message:not(.user)'
  ]
};
