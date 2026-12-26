/**
 * Verified DOM selectors for https://chat.deepseek.com/
 * (login page, chat prompt, file/image upload, send button, and assistant reply).
 */
export const DEEPSEEK_URL = 'https://chat.deepseek.com/';
export const DEEPSEEK_LOGIN_URL = 'https://chat.deepseek.com/sign_in';

export const SELECTORS = {
  // Login screen (/sign_in)
  loginEmailInput: [
    'input.ds-input__input[type="text"][placeholder="Phone number / email address"]',
    'input[placeholder="Phone number / email address"]'
  ],
  loginPasswordInput: [
    'input.ds-input__input[type="password"][placeholder="Password"]',
    'input[type="password"][placeholder="Password"]'
  ],
  loginSubmitButton: [
    '.ds-sign-in-form__main > div[role="button"].ds-button--primary',
    'div[role="button"].ds-button--primary'
  ],

  // Main chat prompt text box
  promptInput: [
    'textarea[placeholder="Message DeepSeek"]',
    'textarea[name="search"]',
    'textarea'
  ],

  // File / image upload input (supports PNG, JPG, WEBP, PDF, TXT, etc.)
  fileInput: [
    'input[type="file"]'
  ],

  // Primary circular Send / Stop button
  sendButton: [
    'div[role="button"].ds-button--primary.ds-button--circle'
  ],

  // Assistant reply markdown container
  assistantMessage: [
    'div.ds-markdown.ds-assistant-message-main-content',
    '.ds-markdown'
  ]
};
