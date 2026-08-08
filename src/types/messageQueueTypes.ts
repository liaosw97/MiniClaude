import type { UUID } from 'crypto';

/**
 * Message queue operation types.
 * NOTE: Reconstructed from consumer usage (the file was missing from the repo).
 */

export type QueueOperation =
    | 'enqueue'
    | 'dequeue'
    | 'remove'
    | 'popAll'
    | 'clear'
    | 'emit'
    | 'subscribe'
    | 'unsubscribe'
    | 'notify'
    | 'snapshot';

export interface QueueOperationMessage {
    type: 'queue-operation';
    operation: QueueOperation;
    timestamp: string;
    sessionId: string;
    content?: string;
    uuid?: UUID | string;
}
