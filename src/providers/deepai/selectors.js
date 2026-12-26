/**
 * Verified DOM selectors for logged-out https://deepai.org/chat (DeepAI Chat)
 */
export const DEEPAI_URL = 'https://deepai.org/chat';

export const SELECTORS = {
  promptInput: [
    'textarea#persistentChatbox',
    '#persistentChatbox'
  ],

  fileInput: [
    '.persistent-compose-area input[type="file"]',
    'input[type="file"]'
  ],

  sendButton: [
    'button#chatSubmitButton',
    '#chatSubmitButton'
  ],

  stopButton: [
    'button#chatStopButton',
    '#chatStopButton'
  ],

  replyCompleteIndicator: [
    '#convo .outputBox .optionsBox',
    '#convo .outputBox button.copytextButton'
  ],

  assistantMessage: [
    '#convo .outputBox > .markdownContainer',
    '#convo .outputBox .markdownContainer'
  ]
};
