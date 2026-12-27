/**
 * Verified DOM selectors for logged-out https://talkai.info/chat/ (TalkAI)
 */
export const TALKAI_URL = 'https://talkai.info/chat/';

export const SELECTORS = {
  promptInput: [
    'textarea#prompt',
    '#prompt'
  ],

  fileInput: [
    'input[type="file"]'
  ],

  sendButton: [
    'button#send',
    'button#send.primary.send'
  ],

  replyCompleteIndicator: [
    '#messages article.bubble.assistant .message-actions',
    '#messages article.bubble.assistant button[data-action="action.copy"]'
  ],

  assistantMessage: [
    '#messages article.bubble.assistant .text.markdown',
    '#messages article.bubble.assistant'
  ]
};
