/**
 * Verified DOM selectors for logged-out https://search.brave.com/ask (Brave Search AI)
 */
export const BRAVE_URL = 'https://search.brave.com/ask';

export const SELECTORS = {
  promptInput: [
    '#tap-input-field',
    'textarea[aria-label="Search"]',
    'input[aria-label="Search"]'
  ],

  sendButton: [
    'button.tap-input-primary-button[aria-label="Ask"]',
    'button[aria-label="Ask"]'
  ],

  stopButton: [
    'button[aria-label="Stop"]'
  ],

  replyCompleteIndicator: [
    '.tap-round-footer',
    'button[aria-label="Copy"]'
  ],

  assistantMessage: [
    '.message.assistant.llm-output',
    '.llm-output'
  ]
};
