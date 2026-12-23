export interface OrderEmailAttachment {
    filename: string;
    contentType: string;
    content: Uint8Array;
}

export interface OrderEmailMessage {
    language?: 'cs' | 'en';
    unsubscribeUrl?: string;
    to: string;
    cc?: string[];
    from: { email: string; name: string };
    replyTo: string;
    subject: string;
    html: string;
    text: string;
    attachments?: OrderEmailAttachment[];
}
