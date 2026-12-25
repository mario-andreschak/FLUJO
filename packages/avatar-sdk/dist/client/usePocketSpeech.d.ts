export interface PocketResult {
    conversationId: string;
    messageId: string;
    locale: string;
    piece?: number;
}
/** A host that speaks a long reply piece by piece says here how many pieces there are. */
export declare const POCKET_PIECES_HEADER = "x-speech-pieces";
/** Output only. The host supplies authenticated canonical-result transport. Each piece is fetched while the one before it plays. */
export declare function usePocketSpeech(request: (result: PocketResult, signal: AbortSignal) => Promise<Response>): {
    enabled: boolean;
    speaking: boolean;
    error: string;
    enable: () => void;
    disable: () => void;
    stop: () => void;
    speak: (result: PocketResult) => void;
};
