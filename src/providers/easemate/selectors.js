/**
 * Verified DOM selectors for logged-out https://www.easemate.ai/webapp/chat (EaseMate AI)
 */
export const EASEMATE_URL = 'https://www.easemate.ai/webapp/chat';

export const SELECTORS = {
  promptInput: [
    'textarea.input-textarea',
    'textarea[placeholder="Ask me anything…"]',
    'textarea'
  ],

  fileInput: [
    '.ant-upload input[type="file"]',
    'input[type="file"]'
  ],

  sendButton: [
    'button[aria-label="Send Message"]',
    'button.custom-button'
  ],

  replyCompleteIndicator: [
    '.chat-message-row.ai .anticon'
  ],

  assistantMessage: [
    '.chat-message-row.ai .chat-message .md-editor-preview',
    '.chat-message-row.ai .chat-message',
    '.chat-message-row.ai'
  ]
};
