/**
 * Verified DOM selectors for logged-out https://chat.z.ai/ (Z.ai GLM)
 */
export const ZAI_URL = 'https://chat.z.ai/';

export const SELECTORS = {
  promptInput: [
    'textarea#chat-input',
    '#chat-input',
    'textarea[placeholder="Send a Message"]'
  ],

  fileInput: [
    'form input[type="file"]',
    'input[type="file"]'
  ],

  sendButton: [
    'button#send-message-button',
    '#send-message-button',
    'button[aria-label="Send Message"]'
  ],

  stopButton: [
    'button[aria-label="Stop"]'
  ],

  // Action bar appears when streaming finishes
  replyCompleteIndicator: [
    'button[aria-label="Copy"]',
    'button[aria-label="Regenerate"]'
  ],

  // Clean assistant reply markdown (excludes the collapsed "Thought Process" block)
  assistantMessage: [
    '.chat-assistant .chat-markdown',
    '.chat-assistant #response-content-container',
    '.chat-assistant'
  ]
};
