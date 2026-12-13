'use strict';

const LitterBoxAccessory = require('../lib/LitterBoxAccessory');
const {HAP, makeInstance, makeMockCharacteristic} = require('./support/mocks');
const {INITIAL_STATE, SEQUENCE} = require('./support/petsnowy-litterbox-capture');

const {Characteristic: C, Service: S} = HAP;

// An accessory whose services behave like HAP's: looked up by type + subtype,
// each with its own characteristics.
function serviceRegistry(accessory) {
    accessory.services = [];
    const create = (type, name, subtype) => {
        const chars = new Map();
        const service = {
            UUID: type.UUID,
            subtype,
            displayName: name,
            chars,
            linked: [],
            getCharacteristic: jest.fn(characteristic => {
                if (!chars.has(characteristic)) chars.set(characteristic, makeMockCharacteristic());
                return chars.get(characteristic);
            }),
            addCharacteristic: jest.fn(characteristic => {
                if (!chars.has(characteristic)) chars.set(characteristic, makeMockCharacteristic());
                return chars.get(characteristic);
            }),
            setPrimaryService: jest.fn(),
            addLinkedService: jest.fn(other => { if (!service.linked.includes(other)) service.linked.push(other); }),
        };
        accessory.services.push(service);
        return service;
    };
    accessory.addService.mockImplementation(create);
    accessory.getServiceById.mockImplementation((type, subtype) =>
        accessory.services.find(service => service.UUID === type.UUID && service.subtype === subtype) || null);
    accessory.getService.mockImplementation(type => accessory.services.find(service => service.UUID === type.UUID));
    accessory.removeService.mockImplementation(service => {
        accessory.services = accessory.services.filter(other => other !== service);
    });
    return create;
}

function makeLitterBox(state = INITIAL_STATE, context = {}) {
    const fixture = makeInstance(LitterBoxAccessory, state, {type: 'LitterBox', name: 'Litter Box', ...context});
    const create = serviceRegistry(fixture.accessory);
    const {accessory, device, instance} = fixture;
    instance._registerCharacteristics({...device.state});
    const handler = device.on.mock.calls.find(([event]) => event === 'change')[1];
    // Like TuyaDevice: only values that differ are reported as changes.
    const change = updates => {
        const changes = {};
        Object.keys(updates).forEach(dp => {
            if (device.state[dp] !== updates[dp]) changes[dp] = updates[dp];
        });
        device.state = {...device.state, ...updates};
        if (Object.keys(changes).length) handler(changes, device.state);
    };
    const service = subtype => accessory.services.find(svc => svc.subtype === subtype);
    const char = (subtype, type) => {
        const svc = service(subtype);
        return svc && svc.chars.get(type);
    };
    const value = (subtype, type) => char(subtype, type).value;
    return {...fixture, create, change, service, char, value};
}

const subtypes = fixture => fixture.accessory.services.map(service => service.subtype).sort();

const DEFAULT_SUBTYPES = ['alert_drawer_full', 'alert_stuck_cat', 'cat', 'childLock', 'cleanNow', 'deodorize', 'doNotDisturb', 'drawer', 'light', 'litterBox', 'topCover'];

// Momentary controls arm short reset timers; keep them off the real clock.
beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('LitterBoxAccessory services', () => {
    test('is an air-purifier category accessory', () => {
        expect(LitterBoxAccessory.getCategory(HAP.Categories)).toBe(HAP.Categories.AIR_PURIFIER);
    });

    test('a new accessory gets every default service with stable subtypes and names', () => {
        const {instance, accessory, platform} = makeInstance(LitterBoxAccessory, {}, {name: 'Litter Box'});
        serviceRegistry(accessory);
        instance._registerPlatformAccessory();
        expect(platform.registerPlatformAccessories).toHaveBeenCalledWith(accessory);
        expect(accessory.services.map(service => service.subtype).sort()).toEqual(DEFAULT_SUBTYPES);
        const byName = Object.fromEntries(accessory.services.map(service => [service.subtype, [service.UUID, service.displayName]]));
        expect(byName).toEqual({
            litterBox: [S.AirPurifier.UUID, 'Litter Box'],
            cat: [S.OccupancySensor.UUID, 'Litter Box Cat'],
            alert_drawer_full: [S.LeakSensor.UUID, 'Litter Box Drawer Full'],
            alert_stuck_cat: [S.LeakSensor.UUID, 'Litter Box Stuck Cat'],
            drawer: [S.ContactSensor.UUID, 'Litter Box Drawer'],
            topCover: [S.ContactSensor.UUID, 'Litter Box Top Cover'],
            light: [S.Lightbulb.UUID, 'Litter Box Light'],
            cleanNow: [S.Switch.UUID, 'Litter Box Clean Now'],
            doNotDisturb: [S.Switch.UUID, 'Litter Box Do Not Disturb'],
            childLock: [S.Switch.UUID, 'Litter Box Child Lock'],
            deodorize: [S.Switch.UUID, 'Litter Box Deodorize'],
        });
        expect(accessory.services.find(service => service.subtype === 'litterBox').setPrimaryService).toHaveBeenCalledWith(true);
    });

    test('registering a cached accessory reuses its services instead of duplicating them', () => {
        const fixture = makeLitterBox();
        const before = [...fixture.accessory.services];
        fixture.instance._registerCharacteristics({...fixture.device.state});
        expect(fixture.accessory.services).toEqual(before);
    });

    test('Empty Litter is absent by default and only added with showEmptyLitter', () => {
        expect(subtypes(makeLitterBox())).not.toContain('emptyLitter');
        const fixture = makeLitterBox(INITIAL_STATE, {showEmptyLitter: true});
        expect(fixture.service('emptyLitter').displayName).toBe('Litter Box Empty Litter');
    });

    test('alert sensors follow alertFaults, and the old single Alert sensor is removed', () => {
        const fixture = makeLitterBox();
        fixture.accessory.addService(S.LeakSensor, 'Litter Box Alert', 'alert');
        const again = makeInstance(LitterBoxAccessory, INITIAL_STATE, {name: 'Litter Box', alertFaults: ['stuck_cat']});
        again.accessory.services = fixture.accessory.services;
        ['addService', 'getServiceById', 'getService', 'removeService'].forEach(method => {
            again.accessory[method] = fixture.accessory[method];
        });
        again.instance._registerCharacteristics({...INITIAL_STATE});
        const alerts = fixture.accessory.services.map(service => service.subtype).filter(subtype => subtype.startsWith('alert'));
        expect(alerts).toEqual(['alert_stuck_cat']);
    });

    test('disabled services are not created', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {
            noLight: true, noDrawerSensor: true, noCoverSensor: true,
            noCleanNow: true, noDoNotDisturb: 'true', noChildLock: 1, noDeodorize: true,
        });
        expect(subtypes(fixture)).toEqual(['alert_drawer_full', 'alert_stuck_cat', 'cat', 'litterBox']);
    });

    test('services switched off later are removed from the cached accessory', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {showEmptyLitter: true, showFilter: true});
        expect(subtypes(fixture)).toEqual([...DEFAULT_SUBTYPES, 'emptyLitter', 'filter'].sort());
        const cached = fixture.accessory;
        const again = makeInstance(LitterBoxAccessory, INITIAL_STATE, {name: 'Litter Box', noLight: true});
        again.accessory.services = cached.services;
        ['addService', 'getServiceById', 'getService', 'removeService'].forEach(method => {
            again.accessory[method] = cached[method];
        });
        again.instance._registerCharacteristics(INITIAL_STATE);
        expect(subtypes({accessory: cached})).toEqual(DEFAULT_SUBTYPES.filter(subtype => subtype !== 'light'));
    });

    test('stale services from another type on the same accessory are removed', () => {
        const {instance, accessory} = makeInstance(LitterBoxAccessory, INITIAL_STATE, {name: 'Litter Box'});
        const create = serviceRegistry(accessory);
        const oldPurifier = create(S.AirPurifier, 'Litter Box');
        const oldAirQuality = create(S.AirQualitySensor, 'Air Quality');
        instance._registerCharacteristics(INITIAL_STATE);
        expect(accessory.services).not.toContain(oldPurifier);
        expect(accessory.services).not.toContain(oldAirQuality);
        expect(subtypes({accessory})).toEqual(DEFAULT_SUBTYPES);
    });

    test('showFilter adds a filter service linked to the main tile', () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '102': 15}, {showFilter: true});
        const filter = fixture.service('filter');
        expect(fixture.service('litterBox').linked).toContain(filter);
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(50);
        expect(fixture.value('filter', C.FilterChangeIndication)).toBe(C.FilterChangeIndication.FILTER_OK);
        fixture.change({'102': 0});
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(0);
        expect(fixture.value('filter', C.FilterChangeIndication)).toBe(C.FilterChangeIndication.CHANGE_FILTER);
        expect(makeLitterBox().service('filter')).toBeUndefined();
    });
});

describe('LitterBoxAccessory missing data points', () => {
    test('registers against an empty first report without throwing', () => {
        const fixture = makeLitterBox({}, {showEmptyLitter: true, showFilter: true});
        expect(fixture.value('litterBox', C.Active)).toBe(C.Active.INACTIVE);
        expect(fixture.value('litterBox', C.CurrentAirPurifierState)).toBe(C.CurrentAirPurifierState.INACTIVE);
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(0);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.NO_FAULT);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(0);
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_DETECTED);
        expect(fixture.value('childLock', C.On)).toBe(false);
        expect(fixture.value('filter', C.FilterChangeIndication)).toBe(C.FilterChangeIndication.FILTER_OK);
    });

    test('the captured first report (no DP 1, 17 or 21) maps cleanly', () => {
        const fixture = makeLitterBox();
        expect(fixture.value('litterBox', C.Active)).toBe(C.Active.ACTIVE);
        expect(fixture.value('litterBox', C.CurrentAirPurifierState)).toBe(C.CurrentAirPurifierState.IDLE);
        expect(fixture.value('litterBox', C.TargetAirPurifierState)).toBe(C.TargetAirPurifierState.AUTO);
        expect(fixture.value('deodorize', C.On)).toBe(false);
        expect(fixture.platform.log.warn).not.toHaveBeenCalled();
        expect(fixture.platform.log.info).not.toHaveBeenCalled();
    });

    test('reads report No Response while disconnected', async () => {
        const fixture = makeLitterBox();
        fixture.device.connected = false;
        const read = fixture.char('alert_drawer_full', C.LeakDetected).onGet.mock.calls[0][0];
        expect(() => read()).toThrow(expect.objectContaining({hapStatus: -70402}));
    });
});

describe('LitterBoxAccessory faults', () => {
    test.each([
        [0, []],
        [1, ['top_cover_fault']],
        [2, ['drawer_fault']],
        [4, ['drawer_full']],
        [64, ['trouble_removal']],
        [12, ['drawer_full', 'stuck_cat']],
        ['6', ['drawer_fault', 'drawer_full']],
        [' 8 ', ['stuck_cat']],
    ])('decodes %p as %p', (value, expected) => {
        expect(LitterBoxAccessory.decodeBitmap(value, LitterBoxAccessory.FAULTS)).toEqual(expected);
    });

    test.each([undefined, null, 'abc', -1, 1.5, {}])('does not decode %p', value => {
        expect(LitterBoxAccessory.decodeBitmap(value, LitterBoxAccessory.FAULTS)).toBeNull();
    });

    test('decodes notifications', () => {
        expect(LitterBoxAccessory.decodeBitmap(256, LitterBoxAccessory.NOTIFICATIONS)).toEqual(['weight_reset']);
        expect(LitterBoxAccessory.decodeBitmap(1, LitterBoxAccessory.NOTIFICATIONS)).toEqual(['M_C_complete']);
    });

    test('drawer full raises the alert and a general fault, and clears again', () => {
        const fixture = makeLitterBox();
        fixture.change({'22': 4});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(C.LeakDetected.LEAK_DETECTED);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.GENERAL_FAULT);
        expect(fixture.platform.log.info).toHaveBeenCalledWith('Litter Box: alert raised: drawer_full');
        fixture.change({'22': 0});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(C.LeakDetected.LEAK_NOT_DETECTED);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.NO_FAULT);
        expect(fixture.platform.log.info).toHaveBeenCalledWith('Litter Box: alert cleared: drawer_full');
    });

    test('stuck cat and drawer full have separate sensors', () => {
        const fixture = makeLitterBox();
        fixture.change({'22': 8});
        expect(fixture.value('alert_stuck_cat', C.LeakDetected)).toBe(1);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(0);
        fixture.change({'22': 4});
        expect(fixture.value('alert_stuck_cat', C.LeakDetected)).toBe(0);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
        fixture.change({'22': 12});
        expect(fixture.value('alert_stuck_cat', C.LeakDetected)).toBe(1);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
    });

    test('an alert already present at startup is reported', () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '22': 4});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
        expect(fixture.platform.log.info).toHaveBeenCalledWith('Litter Box: alert raised: drawer_full');
    });

    test('the transient trouble_removal bit never raises anything by default', () => {
        const fixture = makeLitterBox();
        fixture.change({'22': 64});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(0);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.NO_FAULT);
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_DETECTED);
        expect(fixture.char('alert_drawer_full', C.LeakDetected).updateValue).toHaveBeenCalledTimes(1);
    });

    test('drawer and cover faults open their contact sensors and fault the cat sensor, without an alert', () => {
        const fixture = makeLitterBox();
        fixture.change({'22': 2});
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_NOT_DETECTED);
        expect(fixture.value('topCover', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_DETECTED);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.GENERAL_FAULT);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(0);
        fixture.change({'22': 1});
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_DETECTED);
        expect(fixture.value('topCover', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_NOT_DETECTED);
    });

    test('alertFaults and ignoreFaults accept names, bit numbers and comma lists', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {alertFaults: ['drawer_fault', '0'], ignoreFaults: 'trouble_removal, drawer_fault'});
        expect(subtypes(fixture).filter(subtype => subtype.startsWith('alert_'))).toEqual(['alert_drawer_fault', 'alert_top_cover_fault']);
        expect(fixture.service('alert_drawer_fault').displayName).toBe('Litter Box Drawer Open');
        fixture.change({'22': 4});
        expect(fixture.value('alert_drawer_fault', C.LeakDetected)).toBe(0);
        expect(fixture.value('cat', C.StatusFault)).toBe(1);
        fixture.change({'22': 2});
        expect(fixture.value('alert_drawer_fault', C.LeakDetected)).toBe(1);
        expect(fixture.value('cat', C.StatusFault)).toBe(0);
        fixture.change({'22': 1});
        expect(fixture.value('alert_drawer_fault', C.LeakDetected)).toBe(0);
        expect(fixture.value('alert_top_cover_fault', C.LeakDetected)).toBe(1);
    });

    test('trouble_removal can be opted into alerts', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {alertFaults: ['trouble_removal']});
        fixture.change({'22': 64});
        expect(fixture.value('alert_trouble_removal', C.LeakDetected)).toBe(1);
    });

    test('an empty alertFaults list keeps the default alerts', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {alertFaults: []});
        fixture.change({'22': 4});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
    });

    test('an unknown fault name is warned about once and ignored', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {alertFaults: ['drawer_full', 'litter_low']});
        expect(fixture.platform.log.warn).toHaveBeenCalledTimes(1);
        expect(fixture.platform.log.warn.mock.calls[0][0]).toContain('litter_low');
        fixture.change({'22': 4});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
    });

    test('an unreadable fault value keeps the last known faults', () => {
        const fixture = makeLitterBox();
        fixture.change({'22': 4});
        fixture.change({'22': 'garbage'});
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
        expect(fixture.platform.log.info).not.toHaveBeenCalledWith('Litter Box: alert cleared: drawer_full');
    });

    test('notification and fault changes are logged at debug with names', () => {
        const fixture = makeLitterBox();
        fixture.change({'21': 256});
        fixture.change({'22': 2});
        const lines = fixture.platform.log.debug.mock.calls.map(call => call[0]);
        expect(lines).toContain('Litter Box: notification 256 → weight_reset');
        expect(lines).toContain('Litter Box: faults 2 → drawer_fault (was none)');
    });
});

describe('LitterBoxAccessory status', () => {
    test('the cat sensor follows pet_into', () => {
        const fixture = makeLitterBox();
        fixture.change({'24': 'pet_into'});
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(C.OccupancyDetected.OCCUPANCY_DETECTED);
        fixture.change({'24': 'standby'});
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(C.OccupancyDetected.OCCUPANCY_NOT_DETECTED);
    });

    test('occupiedStatuses is configurable', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {occupiedStatuses: ['pet_into', 'pet_near']});
        fixture.change({'24': 'pet_near'});
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(1);
    });

    test('an unknown status is logged once at debug', () => {
        const fixture = makeLitterBox();
        fixture.change({'24': 'levelling'});
        fixture.change({'24': 'standby'});
        fixture.change({'24': 'levelling'});
        const unknown = fixture.platform.log.debug.mock.calls.filter(call => /unrecognised status/.test(call[0]));
        expect(unknown).toHaveLength(1);
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(0);
    });

    test.each([
        [{'4': true, '24': 'standby'}, C.CurrentAirPurifierState.IDLE],
        [{'4': false, '24': 'standby'}, C.CurrentAirPurifierState.INACTIVE],
        [{'4': false, '24': 'cleaning'}, C.CurrentAirPurifierState.PURIFYING_AIR],
        [{'4': true, '24': 'deodorization'}, C.CurrentAirPurifierState.PURIFYING_AIR],
        [{'4': true, '24': 'enpty'}, C.CurrentAirPurifierState.PURIFYING_AIR],
        [{'4': false, '9': true, '24': 'standby'}, C.CurrentAirPurifierState.PURIFYING_AIR],
        [{'4': true, '24': 'pet_into'}, C.CurrentAirPurifierState.IDLE],
    ])('%p is current state %p', (state, expected) => {
        const fixture = makeLitterBox(state);
        expect(fixture.value('litterBox', C.CurrentAirPurifierState)).toBe(expected);
    });
});

describe('LitterBoxAccessory controls', () => {
    test('Active mirrors and writes auto clean', async () => {
        const fixture = makeLitterBox();
        const active = fixture.char('litterBox', C.Active);
        fixture.change({'4': false});
        expect(active.value).toBe(C.Active.INACTIVE);
        expect(fixture.value('litterBox', C.CurrentAirPurifierState)).toBe(C.CurrentAirPurifierState.INACTIVE);
        await active.onSet.mock.calls[0][0](C.Active.ACTIVE);
        expect(fixture.device.update).toHaveBeenCalledWith({'4': true});
        expect(fixture.device.update).not.toHaveBeenCalledWith(expect.objectContaining({'1': expect.anything()}));
    });

    test('MANUAL starts one clean and reverts to AUTO without re-triggering', async () => {
        const fixture = makeLitterBox();
        const target = fixture.char('litterBox', C.TargetAirPurifierState);
        const set = target.onSet.mock.calls[0][0];
        await set(C.TargetAirPurifierState.MANUAL);
        target.value = C.TargetAirPurifierState.MANUAL; // what HAP does after onSet resolves
        await set(C.TargetAirPurifierState.MANUAL);
        expect(fixture.device.update).toHaveBeenCalledTimes(1);
        expect(fixture.device.update).toHaveBeenCalledWith({'9': true});

        // The device's own reports never write anything back.
        fixture.change({'9': true});
        fixture.change({'24': 'cleaning'});
        jest.advanceTimersByTime(1000);
        expect(target.value).toBe(C.TargetAirPurifierState.AUTO);
        fixture.change({'9': false, '24': 'standby', '21': 1});
        jest.advanceTimersByTime(5000);
        expect(fixture.device.update).toHaveBeenCalledTimes(1);
        expect(target.onGet.mock.calls[0][0]()).toBe(C.TargetAirPurifierState.AUTO);
    });

    test('MANUAL while already cleaning does not send another clean', async () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '24': 'cleaning'});
        await fixture.char('litterBox', C.TargetAirPurifierState).onSet.mock.calls[0][0](C.TargetAirPurifierState.MANUAL);
        expect(fixture.device.update).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1000);
        expect(fixture.value('litterBox', C.TargetAirPurifierState)).toBe(C.TargetAirPurifierState.AUTO);
    });

    test('AUTO is a no-op', async () => {
        const fixture = makeLitterBox();
        await fixture.char('litterBox', C.TargetAirPurifierState).onSet.mock.calls[0][0](C.TargetAirPurifierState.AUTO);
        expect(fixture.device.update).not.toHaveBeenCalled();
    });

    test('Clean Now sends DP 9 even when the last report was true, and follows the device', async () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '9': true});
        const clean = fixture.char('cleanNow', C.On);
        expect(clean.value).toBe(true);
        await clean.onSet.mock.calls[0][0](true);
        expect(fixture.device.update).toHaveBeenCalledWith({'9': true});
        fixture.change({'24': 'cleaning'});
        expect(clean.value).toBe(true);
        fixture.change({'9': false, '24': 'standby'});
        expect(clean.value).toBe(false);
    });

    test('Clean Now snaps back to the device state when nothing happens', async () => {
        const fixture = makeLitterBox();
        const clean = fixture.char('cleanNow', C.On);
        await clean.onSet.mock.calls[0][0](true);
        clean.value = true;
        jest.advanceTimersByTime(1000);
        expect(clean.value).toBe(false);
    });

    test('turning Clean Now off sends nothing', async () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '9': true, '24': 'cleaning'});
        const clean = fixture.char('cleanNow', C.On);
        await clean.onSet.mock.calls[0][0](false);
        clean.value = false;
        expect(fixture.device.update).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1000);
        expect(clean.value).toBe(true);
    });

    test('Deodorize writes DP 17 by default and a configured DP otherwise', async () => {
        const fixture = makeLitterBox();
        await fixture.char('deodorize', C.On).onSet.mock.calls[0][0](true);
        expect(fixture.device.update).toHaveBeenCalledWith({'17': true});
        const custom = makeLitterBox(INITIAL_STATE, {dpDeodorize: 107});
        await custom.char('deodorize', C.On).onSet.mock.calls[0][0](true);
        expect(custom.device.update).toHaveBeenCalledWith({'107': true});
    });

    test('Empty Litter writes DP 109 only when switched on', async () => {
        const fixture = makeLitterBox(INITIAL_STATE, {showEmptyLitter: true});
        const empty = fixture.char('emptyLitter', C.On);
        await empty.onSet.mock.calls[0][0](false);
        expect(fixture.device.update).not.toHaveBeenCalled();
        await empty.onSet.mock.calls[0][0](true);
        expect(fixture.device.update).toHaveBeenCalledWith({'109': true});
    });

    test('child lock is inverted by default', async () => {
        const fixture = makeLitterBox();
        const lock = fixture.char('childLock', C.On);
        expect(lock.value).toBe(false);
        fixture.change({'104': false});
        expect(lock.value).toBe(true);
        await lock.onSet.mock.calls[0][0](false);
        expect(fixture.device.update).toHaveBeenCalledWith({'104': true});
    });

    test('childLockInverted: false maps the DP directly', async () => {
        const fixture = makeLitterBox(INITIAL_STATE, {childLockInverted: false});
        const lock = fixture.char('childLock', C.On);
        expect(lock.value).toBe(true);
        await lock.onSet.mock.calls[0][0](false);
        expect(fixture.device.update).toHaveBeenCalledWith({'104': false});
    });

    test('light and do-not-disturb map to their DPs', async () => {
        const fixture = makeLitterBox();
        await fixture.char('light', C.On).onSet.mock.calls[0][0](true);
        await fixture.char('doNotDisturb', C.On).onSet.mock.calls[0][0](true);
        expect(fixture.device.update).toHaveBeenCalledWith({'16': true});
        expect(fixture.device.update).toHaveBeenCalledWith({'10': true});
        fixture.change({'16': true, '10': true});
        expect(fixture.value('light', C.On)).toBe(true);
        expect(fixture.value('doNotDisturb', C.On)).toBe(true);
    });

    test('every DP can be remapped', async () => {
        const fixture = makeLitterBox({'40': true, '50': 'pet_into', '60': 4}, {dpAutoClean: 40, dpStatus: '50', dpFault: 60, dpManualClean: 70});
        expect(fixture.value('litterBox', C.Active)).toBe(C.Active.ACTIVE);
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(1);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
        await fixture.char('cleanNow', C.On).onSet.mock.calls[0][0](true);
        expect(fixture.device.update).toHaveBeenCalledWith({'70': true});
    });

    test('writes fail with No Response while disconnected', async () => {
        const fixture = makeLitterBox();
        fixture.device.connected = false;
        await expect(fixture.char('light', C.On).onSet.mock.calls[0][0](true)).rejects.toMatchObject({hapStatus: -70402});
        await expect(fixture.char('cleanNow', C.On).onSet.mock.calls[0][0](true)).rejects.toMatchObject({hapStatus: -70402});
    });
});

describe('LitterBoxAccessory capture replay', () => {
    test('the captured sequence never raises an alert and never writes', () => {
        const fixture = makeLitterBox();
        const leaks = [fixture.char('alert_drawer_full', C.LeakDetected), fixture.char('alert_stuck_cat', C.LeakDetected)];
        const occupancy = [];
        SEQUENCE.forEach(step => {
            fixture.change(step.dps);
            occupancy.push(fixture.value('cat', C.OccupancyDetected));
        });
        leaks.forEach(leak => {
            expect(leak.updateValue).toHaveBeenCalledTimes(1);
            expect(leak.value).toBe(0);
        });
        expect(occupancy.filter(value => value === 1)).toHaveLength(1);
        expect(fixture.value('cat', C.StatusFault)).toBe(0);
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(0);
        expect(fixture.value('topCover', C.ContactSensorState)).toBe(0);
        expect(fixture.value('litterBox', C.CurrentAirPurifierState)).toBe(C.CurrentAirPurifierState.IDLE);
        expect(fixture.device.update).not.toHaveBeenCalled();
        expect(fixture.platform.log.info).not.toHaveBeenCalled();
        expect(fixture.platform.log.warn).not.toHaveBeenCalled();
    });
});
