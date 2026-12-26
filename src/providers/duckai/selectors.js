/**
 * Verified DOM selectors for logged-out https://duck.ai/ (Duck.ai)
 */
export const DUCKAI_URL = 'https://duck.ai/';

export const SELECTORS = {
  promptInput: [
    'textarea[name="user-prompt"]',
    '[data-testid="duckai-chat-input"] textarea'
  ],

  fileInput: [
    'input[type="file"]'
  ],

  sendButton: [
    'form button[type="submit"][aria-label="Ask"]',
    'form button[type="submit"][aria-label="Send"]',
    'form button[type="submit"]'
  ],

  replyCompleteIndicator: [
    '[data-message-actions="true"]',
    'button[aria-label="Copy to clipboard"]'
  ],

  assistantMessage: [
    'div[id*="-assistant-message-"]:not([id^="heading-"]) [data-citation-scope="true"]',
    'div[id*="-assistant-message-"]:not([id^="heading-"]) .whitespace-normal',
    'div[id*="-assistant-message-"]:not([id^="heading-"])'
  ]
};
