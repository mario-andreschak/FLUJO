import type { Model } from './model';

/** What an AI of an Antigravity connection takes. Antigravity hands pictures on, and of its AIs only GPT-OSS cannot see them. */
export function antigravityInputs(name = ''): Required<Pick<Model, 'inputModalities' | 'visionInputCapability'>> {
  return /gpt-oss/i.test(name)
    ? { inputModalities: ['text'], visionInputCapability: 'unsupported' }
    : { inputModalities: ['text', 'image'], visionInputCapability: 'supported' };
}
