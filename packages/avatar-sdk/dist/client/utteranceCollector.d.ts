export interface Utterance {
    /** Empty when nothing was said since the part before. */
    chunks: Float32Array[];
    sampleRate: number;
    /** The person is still speaking; the next utterance belongs to the same message. */
    goesOn: boolean;
}
/** Finds speech in the existing microphone. Long speech comes out in parts, each cut where the speaker is quietest. */
export declare class UtteranceCollector {
    readonly sampleRate: number;
    readonly partSeconds: number;
    private pre;
    private preSamples;
    private chunks;
    private samples;
    private onset;
    private quiet;
    private active;
    constructor(sampleRate: number, partSeconds?: number);
    reset(): void;
    push(samples: Float32Array, voiced: boolean): Utterance | undefined;
    private keep;
    /** Index after the calmest moment in the last third of the part. */
    private quietest;
}
