/**
 * Verified DOM selectors for logged-out https://iask.ai/ (iAsk AI)
 */
export const IASK_URL = 'https://iask.ai/';

export const SELECTORS = {
  promptInput: [
    'textarea#q-main',
    '#q-main'
  ],

  sendButton: [
    'button#main-ask-button',
    '#main-ask-button'
  ],

  stopButton: [
    'button[aria-label="Click to stop response"]'
  ],

  replyCompleteIndicator: [
    '#action-bar',
    '#copy-content-bottom'
  ],

  assistantMessage: [
    '#text',
    '#output #text'
  ]
};
