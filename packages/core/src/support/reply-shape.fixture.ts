// The 20-reply replay set of the room-reply measure (ISS-2045), written through the guide in the shapes of the
// #SidCRM room, taken from issue and feedback records because its transcripts are fenced from this box.
// `PLANTED` breaks each rule once.
import type { ReplayReply } from './reply-shape.js';

export const REPLAYED: ReplayReply[] = [
  {
    id: 'status-1',
    about: 'plain',
    images: [],
    text: 'The export is fixed and live.\nTry it again from Orders; the file now opens in Excel.',
  },
  {
    id: 'status-2',
    about: 'plain',
    images: [],
    text: 'The price list synced at 09:10.\nAll 214 products show the new price.',
  },
  {
    id: 'status-3',
    about: 'plain',
    images: [],
    text: 'Nothing is wrong with your account.\nThe login failed because the password was reset today; use "Forgot password" once.',
  },
  {
    id: 'status-4',
    about: 'plain',
    images: [],
    text: 'The invoice was sent on 20 Dec to the address on the order.\nIt is in the customer’s inbox, not spam.',
  },
  {
    id: 'status-5',
    about: 'plain',
    images: [],
    text: 'Done: the store now closes at 22:00.\nTo undo, set the closing time back in Settings > Hours.',
  },
  {
    id: 'status-6',
    about: 'plain',
    images: [],
    text: 'Your report is ready.\nIt covers 1-20 Dec: 312 orders, 4 refunds.\nThe full table is in the linked page below.\nhttps://app.example.test/reports/dec',
  },
  {
    id: 'screen-1',
    about: 'screen',
    images: ['marked_screenshot'],
    text: 'The Refund button is under the order, top right.\nPress it, pick the items, confirm.',
  },
  {
    id: 'screen-2',
    about: 'screen',
    images: ['marked_screenshot'],
    text: 'Stock is edited on the product page, in the box marked.\nSave with the green button.',
  },
  {
    id: 'screen-3',
    about: 'screen',
    images: ['marked_screenshot'],
    text: 'The discount code field is on the last checkout step.\nIt is marked in the picture.',
  },
  {
    id: 'screen-4',
    about: 'screen',
    images: ['marked_screenshot'],
    text: 'Your orders are under Sales > Orders.\nThe filter is the marked icon, left of Search.',
  },
  {
    id: 'screen-5',
    about: 'screen',
    images: ['marked_screenshot'],
    text: 'The error comes from the empty Phone field, marked.\nFill it in and the order saves.',
  },
  {
    id: 'flow-1',
    about: 'flow',
    images: ['diagram'],
    text: 'A return goes in four steps, shown in the picture.\nCustomer asks, you approve, the parcel comes back, the refund is paid.',
  },
  {
    id: 'flow-2',
    about: 'flow',
    images: ['diagram'],
    text: 'A new store is set up in three steps, shown in the picture.\nThe last one, the domain, takes up to a day.',
  },
  {
    id: 'flow-3',
    about: 'flow',
    images: ['diagram'],
    text: 'The picture shows how an order reaches the warehouse.\nIt waits for payment first; unpaid orders stop there.',
  },
  {
    id: 'choice-1',
    about: 'choice',
    images: ['table'],
    text: 'Which shipping rule should the new store use?\n1) Flat fee - simple, loses money on heavy parcels\n2) By weight - fair, needs weights on every product\nI recommend 2: your catalogue already has weights.\nReply 1 or 2',
  },
  {
    id: 'choice-2',
    about: 'choice',
    images: ['table'],
    text: 'Send the reminder to all customers or only unpaid ones?\n1) All - reaches everyone, some will be annoyed\n2) Unpaid only - fewer messages, misses partial payments\nI recommend 2: it is what the reminder is for.\nReply 1 or 2',
  },
  {
    id: 'choice-3',
    about: 'choice',
    images: ['table'],
    text: 'Where should the new button go?\n1) Top bar - always visible, crowds mobile\n2) Order page - tidy, found only inside an order\nI recommend 1: staff use it on every order.\nReply 1 or 2',
  },
  {
    id: 'ask-1',
    about: 'plain',
    images: [],
    text: 'Can I turn on the nightly stock sync?\n1) Yes - stock is right by morning, uses the API at night\n2) Not yet - nothing changes\nI recommend 1: it can be switched off again at any time.\nReply 1 or 2',
  },
  {
    id: 'ask-2',
    about: 'plain',
    images: [],
    text: 'Archive the 38 closed campaigns?\n1) Archive - clears the list, they stay searchable\n2) Keep - list stays long\nI recommend 1: nothing is lost.\nReply 1 or 2',
  },
  {
    id: 'ask-3',
    about: 'plain',
    images: [],
    text: 'Remap the supplier’s new file columns or wait for their fix?\n1) Remap - minutes, can be reverted\n2) Wait - nothing changes meanwhile\nI recommend 1: it can be reverted.\nReply 1 or 2',
  },
];

export const PLANTED: Record<string, { text: string; rule: RegExp }> = {
  'a long reply': {
    text: 'The export was failing.\nWe found the cause in the date column.\nIt happened after the update.\nThe fix is written.\nIt was tested on two accounts.\nIt will be live tonight.\nTell us if it still fails.',
    rule: /runs 7 lines, the bar is 5/,
  },
  'a table written as text': {
    text: 'Prices by plan:\n| Plan | Price |\n|---|---|\n| Basic | 10 |',
    rule: /writes a table as text/,
  },
  'an option block with no recommendation': {
    text: 'Which rule should apply?\n1) Flat fee - simple\n2) By weight - fair',
    rule: /option block with no line recommending/,
  },
  'a choice asked inside a paragraph (two ways, no recommendation)': {
    text: 'The release is blocked on the key. Should it go on either by asking the owner for the key or by rebuilding on the old one? The first takes a day.',
    rule: /choice inside a paragraph/,
  },
  'a question offering A or B inside prose': {
    text: 'The supplier changed the columns, so do you want the import remapped now or held until they fix it? I would go with remapping.',
    rule: /choice inside a paragraph/,
  },
  'a question with no recommendation': {
    text: 'Should I archive the closed campaigns?',
    rule: /asks with no option block and no line recommending/,
  },
  'an option that explains itself': {
    text: 'Which rule should apply?\n1) Flat fee, which charges the same for every parcel whatever it weighs and so is simple to explain to customers\n2) By weight - fair\nI recommend 2: fair.\nReply 1 or 2',
    rule: /option line\(s\) run over 14 words/,
  },
  'a background paragraph above the question': {
    text: 'Last week the supplier changed the file.\nSince then the import skips rows.\nRemap or wait?\n1) Remap - minutes\n2) Wait - nothing changes\nI recommend 1: it can be reverted.\nReply 1 or 2',
    rule: /background above the question/,
  },
};
