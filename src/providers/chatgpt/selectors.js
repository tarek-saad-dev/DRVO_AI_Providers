/**
 * Verified DOM selectors for logged-out https://chatgpt.com/
 * (text prompt, photo upload, send button, and assistant reply completion).
 */
export const CHATGPT_URL = 'https://chatgpt.com/';

export const SELECTORS = {
  optionalDismiss: [
    'a:has-text("Stay logged out")',
    'button:has-text("Stay logged out")'
  ],

  promptInput: [
    '#mobile-composer-prompt',
    'textarea[name="prompt"][aria-label="Chat with ChatGPT"]',
    '#prompt-textarea'
  ],

  imageFileInput: [
    'input[type="file"]#octane-mobile-composer-files-input',
    'input[type="file"][accept]:not([capture])',
    'input[type="file"]'
  ],

  addMenuButton: [
    'button[aria-label="Add files and more"]',
    'button[data-composer-action][popovertarget="octane-mobile-composer-actions-popover"]'
  ],

  addPhotosButton: [
    'button[data-octane-native-image-picker-trigger][data-octane-native-image-picker-source="files"]'
  ],

  sendButton: [
    'button[data-composer-submit]',
    'button[type="submit"][aria-label="Send message"]',
    'button[data-testid="send-button"]'
  ],

  stopButton: [
    'button[aria-label="Stop generating"]',
    'button[data-testid="stop-button"]'
  ],

  completedAssistantMessage: [
    'li[data-message-role="assistant"][data-message-complete] [data-assistant-markdown-root]',
    'li[data-message-role="assistant"][data-message-complete] [data-assistant-markdown]'
  ],

  assistantMessage: [
    'li[data-message-role="assistant"] [data-assistant-markdown-root]',
    'li[data-message-role="assistant"] [data-assistant-markdown]',
    '[data-message-author-role="assistant"]',
    'article[data-testid^="conversation-turn-"]:last-of-type'
  ]
};
