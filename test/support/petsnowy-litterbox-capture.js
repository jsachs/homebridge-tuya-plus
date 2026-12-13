'use strict';

// Sanitised from a LAN capture (protocol 3.4) of a PetSnowy SNOW+ litter box
// (Tuya category `msp`, product id bdfimkssp9ews36b). Device id, key and
// addresses removed. The DP set of the first report is as captured; where the
// capture notes don't record a value (9, 10, 16, 107, 109, 110, 112, 117,
// 118) a plausible idle value is used. DPs 1, 6, 7, 8, 17 and 23 never
// appeared during the ~4 minute capture, and 21 only arrived later.
const INITIAL_STATE = {
    '4': true,
    '5': 10,
    '9': false,
    '10': false,
    '16': false,
    '22': 0,
    '24': 'standby',
    '102': 0,
    '104': true,
    '107': false,
    '109': false,
    '110': false,
    '112': false,
    '117': 0,
    '118': 0,
};

// Each step is one report from the device, in capture order. `after` is the
// approximate delay since the previous step, in seconds.
const SEQUENCE = [
    {label: 'weight reset notification', after: 2, dps: {'21': 256}},

    {label: 'cat enters', after: 20, dps: {'24': 'pet_into'}},
    {label: 'cat leaves', after: 25, dps: {'24': 'standby'}},

    {label: 'manual clean requested from the app', after: 10, dps: {'9': true}},
    {label: 'cleaning starts', after: 1, dps: {'24': 'cleaning'}},
    {label: 'manual clean completes', after: 90, dps: {'9': false, '24': 'standby', '21': 1}},

    {label: 'drawer pulled out', after: 10, dps: {'22': 2}},
    {label: 'drawer reinserted (transient trouble_removal)', after: 8, dps: {'22': 64}},
    {label: 'drawer recovered', after: 2.5, dps: {'22': 0}},

    {label: 'top cover removed', after: 10, dps: {'22': 1}},
    {label: 'top cover refitted (transient trouble_removal)', after: 8, dps: {'22': 64}},
    {label: 'top cover recovered', after: 2.5, dps: {'22': 0}},
];

module.exports = {INITIAL_STATE, SEQUENCE};
