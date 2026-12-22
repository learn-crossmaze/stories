/**
 * Staff console strings for Organisation → Devices (docs/HRMS.md §8, "Check-in kiosk"): a branch's check-in kiosks,
 * set up from any computer with a one-time pairing link, and the staff cards they read. The kiosk page's own words
 * are in strings/attendance.ts (`atx`).
 */
export const dv = {
  nav: 'Devices',
  title: 'Devices',
  intro: 'The devices at the branch that staff check in with. Choose the branch at the top.',
  tabsLabel: 'Kinds of device',
  tabs: { kiosks: 'Attendance kiosks', phones: 'Scanner phones', usb: 'USB scanners' } as Record<'kiosks' | 'phones' | 'usb', string>,
  phonesEmpty: 'No scanner phones yet',
  phonesEmptyBody: 'Phones that scan books at the desk will be set up here.',
  usbEmpty: 'No USB scanners yet',
  usbEmptyBody: 'Barcode scanners plugged into the desk’s computers will be listed here.',

  // ---- Add a kiosk
  addTitle: 'Add a kiosk',
  addIntro:
    'A tablet at the branch door where staff check in and out: they scan their staff card, or choose their name and enter their PIN. Set it up from this computer: the tablet opens a link (or scans a QR code) and is ready. Nobody signs in on it.',
  setUpTablet: 'Set up a tablet',
  added: (name: string) => `${name} is added. Open the link on the tablet within 30 minutes.`,

  // ---- Pairing
  pairTitle: (name: string) => `Set up ${name}`,
  pairSteps: 'On the tablet at the door, scan this QR code with its camera, or open the link in its browser. It pairs by itself and starts scanning.',
  pairLinkLabel: 'Pairing link',
  copyLink: 'Copy the link',
  copied: 'Copied.',
  copyFailed: 'Couldn’t copy: select the link and copy it.',
  pairWorksUntil: (time: string) => `The link works once, until ${time}. After that, choose “Pair again” for a new one.`,
  pairAfter: 'Then lock the tablet to the page (Android: screen pinning; iPad: Guided Access) and allow the camera.',
  pairExpired: 'This pairing link no longer works. Choose “Pair again” for a new one.',
  done: 'Done',

  // ---- The list
  listTitle: 'Kiosks at this branch',
  none: 'No kiosks at this branch yet',
  noneBody: 'Add one above: name it, then set up the tablet with the link.',
  colKiosk: 'Kiosk',
  colState: 'State',
  colLastPunch: 'Last check-in',
  colSetUp: 'Set up by',
  stateWorking: (time: string) => `Working · seen ${time}`,
  stateQuiet: (time: string) => `Quiet since ${time}`,
  stateNeverSeen: 'Not heard from yet',
  stateAsleepUntil: (time: string) => `Asleep until ${time}`,
  stateAsleep: 'Asleep',
  stateWaiting: 'Waiting to be paired',
  stateLinkExpired: 'Waiting to be paired · link no longer works',
  stateOff: 'Switched off',
  quietHint: 'Not heard from for 15 minutes in opening hours: is it plugged in and on the Wi-Fi?',
  /** Card scans it kept offline that StoryMaze then refused for good (shown for a week after the last). */
  refusedScans: (n: number, last: string) => `${n === 1 ? 'A scan' : `${n} scans`} kept without internet could not be recorded (the last on ${last}). Your notices say whose.`,
  never: 'Not yet',

  // ---- More menu
  showCode: 'Show the pairing code',
  rename: 'Rename…',
  move: 'Move to another branch…',
  pairAgain: 'Pair again',
  switchOff: 'Switch off…',
  delete: 'Delete…',
  deleteNeedsOff: 'Switch it off first.',
  renameTitle: (name: string) => `Rename ${name}`,
  moveTitle: (name: string) => `Move ${name} to another branch`,
  moveBody: 'It keeps its tablet and key: nothing to set up again. From now on its check-ins are for the new branch; those it took stay with this one.',
  moveTo: 'Branch',
  moveAction: 'Move',
  noOtherBranch: 'There’s no other branch whose kiosks you look after.',
  moved: (name: string, branch: string) => `${name} now works for ${branch}.`,
  pairAgainTitle: (name: string) => `Pair ${name} again?`,
  pairAgainBody: 'A new pairing link is made. The tablet paired now stops working at once, and scans it still holds are no longer taken.',
  switchOffTitle: (name: string) => `Switch off ${name}?`,
  switchOffBody: 'Its key stops working at once. To use it again, choose “Pair again” and set the tablet up.',
  switchedOff: (name: string) => `${name} is switched off.`,
  deleteTitle: (name: string) => `Delete ${name}?`,
  deleteBody: 'It leaves the list. Check-ins it took stay in the attendance history.',
  deleteAction: 'Delete',
  deleted: (name: string) => `${name} is deleted.`,
  saved: 'Saved.',

  // ---- Test card
  testTitle: 'Test card',
  testIntro: 'Hold this QR code up to a kiosk’s camera: the kiosk says the camera works, and records nothing. Print it to keep one at the branch.',
  printTest: 'Print the test card',
  testCardCaption: 'StoryMaze kiosk test card',
};
