/**
 * One line and a prompt with every option turned on, used and turned off among
 * them. It can be repeated on one connection, and every round is alike except
 * that the character set is agreed only in the first.
 */
export const everyOption: readonly number[] = [
  "You wal",
  [255, 251, 25],
  [255, 253, 3],
  [255, 253, 24],
  [255, 250, 24, 1, 255, 240],
  "k n",
  [255, 250, 24, 1, 255, 240],
  [255, 253, 31],
  [255, 251, 42],
  [255, 250, 42, 1],
  ";Big5;UTF-8",
  [255, 240],
  [255, 253, 42],
  [255, 250, 42, 2],
  "UTF-8",
  [255, 240],
  // Refused, and one that Skeria does not know.
  [255, 251, 86],
  [255, 251, 201],
  [255, 250, 201],
  'Room.Info {"name":"Café',
  // An escaped 255 inside a message, and then one inside a character's line.
  [255, 255],
  '"}',
  [255, 240],
  "orth, caf",
  [0xc3, 255, 251, 1, 0xa9, 255, 255],
  ".\r",
  [255, 241],
  "\n> ",
  [255, 239],
  [255, 252, 1],
  [255, 252, 25],
  [255, 254, 3],
  [255, 254, 24],
  [255, 254, 31],
  [255, 252, 42],
  [255, 254, 42],
  [255, 252, 201],
].flatMap((part) =>
  typeof part === "string" ? [...new TextEncoder().encode(part)] : part,
);
