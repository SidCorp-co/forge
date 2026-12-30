// The uploads module's ports, filled once at boot: a conversation attachment is stored by the
// conversations context, a feedback item's file and a mockup's are read from their owners' faces,
// so a download ticket or a fetch reaches each without uploads importing a context above work.

import { persistConversationAttachment } from './conversations/index.js';
import { feedbackAttachmentOf } from './feedback/index.js';
import { mockupFileOf } from './mockups/index.js';
import { provideUploadPorts } from './uploads/index.js';

export function provideUploadSidePorts(): void {
  provideUploadPorts({ persistConversationAttachment, feedbackAttachmentOf, mockupFileOf });
}
