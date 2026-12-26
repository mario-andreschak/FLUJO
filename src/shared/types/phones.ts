/** How a phone is told about the chats, by the same choices a computer has. */
export interface PhoneChoices {
  language: string;
  sound: boolean;
  /** Also while the person uses FLUJO, though not about the chat they look at. */
  always: boolean;
  withoutName: boolean;
}

/** What a browser gives out when it lets FLUJO send messages. */
export interface PhoneAddress {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PhoneRegistration {
  address: PhoneAddress;
  name: string;
  choices: PhoneChoices;
  /** What the same phone was before its browser gave out a new address. */
  before?: string;
}

export interface PhoneView {
  id: string;
  name: string;
  since: number;
  choices: PhoneChoices;
  /** The last message did not get through yet; FLUJO goes on trying. */
  isWaiting?: true;
}

export interface PhonesView {
  /** The key a browser has to know to let this FLUJO send messages. Only for a page that asks for it. */
  publicKey?: string;
  phones: PhoneView[];
  /** How many chats wait for the person, in all their workspaces. Only for somebody with a phone. */
  waiting?: number;
}

/** How a phone reaches this FLUJO. */
export interface WayIn {
  /** Other devices are let in, and they have to sign in. */
  isOpen: boolean;
  /** The best one first: a secure one, or the likeliest of the home network. */
  addresses: { address: string; isSecure: boolean }[];
}

/**
 * What reaches the script of the page on a phone. The names are those of "declarative web push", so that an iPhone
 * shows it also when the script cannot run. Without `notification` it only takes back what was shown under `close`.
 */
export interface PhoneMessage {
  web_push: 8030;
  mutable: true;
  notification?: { title: string; body: string; navigate: string; tag: string; silent: boolean; app_badge: string };
  close?: string;
  waiting: number;
}
