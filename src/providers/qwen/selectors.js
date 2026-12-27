/**
 * DOM selectors for https://chat.qwen.ai/
 *
 * STATUS: UNVERIFIED first draft (written without live DOM access).
 * Run `node scripts/inspect-qwen.js`, then replace/reorder the lists below with the
 * stable selectors from the report. Each list is tried in order; first match wins.
 */
export const QWEN_URL = 'https://chat.qwen.ai/';

export const SELECTORS = {
  // Main prompt box (textarea or contenteditable)
  promptInput: [
    'textarea#chat-input',
    'textarea[placeholder]',
    'textarea',
    'div[contenteditable="true"]'
  ],

  // File / image upload input (hidden input is fine; we use setInputFiles)
  fileInput: ['input[type="file"]'],

  // Active Send button
  sendButton: [
    'button#send-message-button',
    'button[type="submit"]',
    'button[aria-label*="Send" i]'
  ],

  // Stop-generating button (present only while streaming)
  stopButton: [
    'button[aria-label*="Stop" i]',
    'button.stop-button',
    'button[class*="stop"]'
  ],

  // Assistant reply text container (last match = newest reply)
  assistantMessage: [
    '.response-message-content',
    '.qwen-markdown',
    '.markdown-prose'
  ],

  // Collapsible thinking / reasoning blocks, removed from the extracted reply
  thinkingBlock: [
    '[class*="thinking"]',
    '[class*="reasoning"]',
    'details'
  ],

  // Appears only after generation has finished (action bar under the reply)
  completionIndicator: [
    'button[aria-label*="Copy" i]',
    'button[class*="copy"]'
  ],

  // Any visible element indicating a human check
  challenge: [
    'iframe[src*="challenges.cloudflare.com"]',
    'iframe[src*="captcha"]',
    'input[name="cf-turnstile-response"]',
    '[class*="captcha"]',
    '#nc_1_wrapper',
    'text=Verify you are human'
  ]
};
