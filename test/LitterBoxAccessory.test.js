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

function makeLitterBox(state = INITIAL_STATE, context = {}, prepare = () => {}) {
    const fixture = makeInstance(LitterBoxAccessory, state, {type: 'LitterBox', name: 'Litter Box', ...context});
    const create = serviceRegistry(fixture.accessory);
    prepare(create);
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

// Registers a second instance against an already cached accessory, as a
// Homebridge restart with a changed config would.
function restart(cached, context = {}) {
    const again = makeInstance(LitterBoxAccessory, INITIAL_STATE, {type: 'LitterBox', name: 'Litter Box', ...context});
    again.accessory.services = cached.services;
    ['addService', 'getServiceById', 'getService', 'removeService'].forEach(method => {
        again.accessory[method] = cached[method];
    });
    again.instance._registerCharacteristics({...INITIAL_STATE});
    return again;
}

// Nothing reaches the device, and no characteristic accepts a write from HomeKit.
function expectReadOnly(fixture) {
    expect(fixture.device.update).not.toHaveBeenCalled();
    fixture.accessory.services.forEach(service => {
        (service.chars ? [...service.chars.values()] : []).forEach(characteristic => {
            expect(characteristic.onSet).not.toHaveBeenCalled();
        });
    });
}

const subtypes = fixture => fixture.accessory.services.map(service => service.subtype).sort();

const DEFAULT_SUBTYPES = ['alert_drawer_full', 'alert_stuck_cat', 'cat', 'drawer', 'topCover'];

beforeEach(() => {
    jest.useFakeTimers();
});

afterEach(() => {
    jest.useRealTimers();
});

describe('LitterBoxAccessory services', () => {
    test('is a sensor category accessory', () => {
        expect(LitterBoxAccessory.getCategory(HAP.Categories)).toBe(HAP.Categories.SENSOR);
    });

    test('a new accessory gets every default sensor with stable subtypes and names', () => {
        const {instance, accessory, platform} = makeInstance(LitterBoxAccessory, {}, {name: 'Litter Box'});
        serviceRegistry(accessory);
        instance._registerPlatformAccessory();
        expect(platform.registerPlatformAccessories).toHaveBeenCalledWith(accessory);
        expect(accessory.services.map(service => service.subtype).sort()).toEqual(DEFAULT_SUBTYPES);
        const byName = Object.fromEntries(accessory.services.map(service => [service.subtype, [service.UUID, service.displayName]]));
        expect(byName).toEqual({
            cat: [S.OccupancySensor.UUID, 'Litter Box Cat'],
            alert_drawer_full: [S.LeakSensor.UUID, 'Litter Box Drawer Full'],
            alert_stuck_cat: [S.LeakSensor.UUID, 'Litter Box Stuck Cat'],
            drawer: [S.ContactSensor.UUID, 'Litter Box Drawer'],
            topCover: [S.ContactSensor.UUID, 'Litter Box Top Cover'],
        });
        expect(accessory.services.find(service => service.subtype === 'cat').setPrimaryService).toHaveBeenCalledWith(true);
    });

    test('registering a cached accessory reuses its services instead of duplicating them', () => {
        const fixture = makeLitterBox();
        const before = [...fixture.accessory.services];
        fixture.instance._registerCharacteristics({...fixture.device.state});
        expect(fixture.accessory.services).toEqual(before);
    });

    test('a cached accessory from the earlier build loses its controls and keeps its sensors', () => {
        const old = {};
        const fixture = makeLitterBox({...INITIAL_STATE, '22': 4}, {}, create => {
            old.purifier = create(S.AirPurifier, 'Litter Box', 'litterBox');
            old.filter = create(S.FilterMaintenance, 'Litter Box Filter', 'filter');
            old.purifier.addLinkedService(old.filter);
            old.cat = create(S.OccupancySensor, 'Litter Box Cat', 'cat');
            old.alert = create(S.LeakSensor, 'Litter Box Alert', 'alert');
            old.drawerFull = create(S.LeakSensor, 'Litter Box Drawer Full', 'alert_drawer_full');
            old.stuckCat = create(S.LeakSensor, 'Litter Box Stuck Cat', 'alert_stuck_cat');
            old.drawer = create(S.ContactSensor, 'Litter Box Drawer', 'drawer');
            old.topCover = create(S.ContactSensor, 'Litter Box Top Cover', 'topCover');
            old.light = create(S.Lightbulb, 'Litter Box Light', 'light');
            ['cleanNow', 'doNotDisturb', 'childLock', 'deodorize', 'emptyLitter'].forEach(subtype => {
                old[subtype] = create(S.Switch, 'Litter Box ' + subtype, subtype);
            });
        });
        expect(subtypes(fixture)).toEqual(DEFAULT_SUBTYPES);
        ['purifier', 'filter', 'alert', 'light', 'cleanNow', 'doNotDisturb', 'childLock', 'deodorize', 'emptyLitter'].forEach(name => {
            expect(fixture.accessory.services).not.toContain(old[name]);
        });
        ['cat', 'drawerFull', 'stuckCat', 'drawer', 'topCover'].forEach(name => {
            expect(fixture.accessory.services).toContain(old[name]);
        });
        expect(old.cat.setPrimaryService).toHaveBeenCalledWith(true);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(C.LeakDetected.LEAK_DETECTED);
        expectReadOnly(fixture);
    });

    test('alert sensors follow alertFaults across restarts', () => {
        const fixture = makeLitterBox();
        restart(fixture.accessory, {alertFaults: ['stuck_cat']});
        const alerts = fixture.accessory.services.map(service => service.subtype).filter(subtype => subtype.startsWith('alert'));
        expect(alerts).toEqual(['alert_stuck_cat']);
    });

    test('disabled sensors are not created', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {noDrawerSensor: true, noCoverSensor: 'true'});
        expect(subtypes(fixture)).toEqual(['alert_drawer_full', 'alert_stuck_cat', 'cat']);
    });

    test('options from the earlier build are ignored', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {
            noLight: false, noCleanNow: false, showEmptyLitter: true, dpAutoClean: 4, dpManualClean: 9, childLockInverted: true,
        });
        expect(subtypes(fixture)).toEqual(DEFAULT_SUBTYPES);
        expect(fixture.platform.log.warn).not.toHaveBeenCalled();
    });

    test('sensors switched off later are removed from the cached accessory', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {showFilter: true});
        expect(subtypes(fixture)).toEqual([...DEFAULT_SUBTYPES, 'filter'].sort());
        restart(fixture.accessory, {noDrawerSensor: true});
        expect(subtypes(fixture)).toEqual(DEFAULT_SUBTYPES.filter(subtype => subtype !== 'drawer'));
    });

    test('stale services from another type on the same accessory are removed', () => {
        const old = {};
        const fixture = makeLitterBox(INITIAL_STATE, {}, create => {
            old.purifier = create(S.AirPurifier, 'Litter Box');
            old.airQuality = create(S.AirQualitySensor, 'Air Quality');
        });
        expect(fixture.accessory.services).not.toContain(old.purifier);
        expect(fixture.accessory.services).not.toContain(old.airQuality);
        expect(subtypes(fixture)).toEqual(DEFAULT_SUBTYPES);
    });

    test('showFilter adds a standalone filter service', () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '102': 15}, {showFilter: true});
        const filter = fixture.service('filter');
        expect(filter.UUID).toBe(S.FilterMaintenance.UUID);
        expect(filter.displayName).toBe('Litter Box Filter');
        expect(fixture.accessory.services.some(service => service.linked.includes(filter))).toBe(false);
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(50);
        expect(fixture.value('filter', C.FilterChangeIndication)).toBe(C.FilterChangeIndication.FILTER_OK);
        fixture.change({'102': 0});
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(0);
        expect(fixture.value('filter', C.FilterChangeIndication)).toBe(C.FilterChangeIndication.CHANGE_FILTER);
        expect(makeLitterBox().service('filter')).toBeUndefined();
    });

    test('filterLifeDays sets what counts as 100%', () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '102': 15}, {showFilter: true, filterLifeDays: 60});
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(25);
    });
});

describe('LitterBoxAccessory missing data points', () => {
    test('registers against an empty first report without throwing', () => {
        const fixture = makeLitterBox({}, {showFilter: true});
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(0);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.NO_FAULT);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(0);
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_DETECTED);
        expect(fixture.value('filter', C.FilterChangeIndication)).toBe(C.FilterChangeIndication.FILTER_OK);
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(100);
    });

    test('the captured first report (no DP 1, 17 or 21) maps cleanly', () => {
        const fixture = makeLitterBox();
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(0);
        expect(fixture.value('cat', C.StatusFault)).toBe(C.StatusFault.NO_FAULT);
        expect(fixture.value('alert_stuck_cat', C.LeakDetected)).toBe(0);
        expect(fixture.value('topCover', C.ContactSensorState)).toBe(C.ContactSensorState.CONTACT_DETECTED);
        expect(fixture.platform.log.warn).not.toHaveBeenCalled();
        expect(fixture.platform.log.info).not.toHaveBeenCalled();
    });

    test('reads report No Response while disconnected', () => {
        const fixture = makeLitterBox();
        fixture.device.connected = false;
        [['alert_drawer_full', C.LeakDetected], ['cat', C.OccupancyDetected], ['drawer', C.ContactSensorState]].forEach(([subtype, type]) => {
            const read = fixture.char(subtype, type).onGet.mock.calls[0][0];
            expect(() => read()).toThrow(expect.objectContaining({hapStatus: -70402}));
        });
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
        expect(fixture.platform.log.debug).toHaveBeenCalledWith('Litter Box: faults at startup: drawer_full');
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
        expect(fixture.platform.log.debug).toHaveBeenCalledWith('Litter Box: ignoring unrecognised fault value "garbage"');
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

    test('status changes are logged at debug with how long the last status lasted', () => {
        const fixture = makeLitterBox();
        jest.advanceTimersByTime(20000);
        fixture.change({'24': 'pet_into'});
        jest.advanceTimersByTime(25000);
        fixture.change({'24': 'standby'});
        const lines = fixture.platform.log.debug.mock.calls.map(call => call[0]);
        expect(lines).toContain('Litter Box: status standby → pet_into after 20s');
        expect(lines).toContain('Litter Box: status pet_into → standby after 25s');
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
});

describe('LitterBoxAccessory data points', () => {
    test('every DP can be remapped', () => {
        const fixture = makeLitterBox({'50': 'pet_into', '60': 4, '70': 15}, {dpStatus: '50', dpFault: 60, dpFilterDays: 70, dpNotification: 80, showFilter: true});
        expect(fixture.value('cat', C.OccupancyDetected)).toBe(1);
        expect(fixture.value('alert_drawer_full', C.LeakDetected)).toBe(1);
        expect(fixture.value('filter', C.FilterLifeLevel)).toBe(50);
        fixture.change({'80': 1, '24': 'pet_into', '22': 8});
        expect(fixture.value('alert_stuck_cat', C.LeakDetected)).toBe(0);
        expect(fixture.platform.log.debug).toHaveBeenCalledWith('Litter Box: notification 1 → M_C_complete');
    });
});

describe('LitterBoxAccessory is read-only', () => {
    test('no characteristic takes writes from HomeKit, and startup sends nothing', () => {
        const fixture = makeLitterBox({...INITIAL_STATE, '22': 12}, {showFilter: true, alertFaults: ['drawer_full', 'stuck_cat', 'drawer_fault']});
        expectReadOnly(fixture);
    });

    test('the class has no write paths left', () => {
        const methods = Object.getOwnPropertyNames(LitterBoxAccessory.prototype);
        expect(methods.filter(method => /^set/.test(method))).toEqual([]);
    });
});

describe('LitterBoxAccessory capture replay', () => {
    test('the captured sequence never raises an alert and never writes', () => {
        const fixture = makeLitterBox(INITIAL_STATE, {showFilter: true});
        const leaks = [fixture.char('alert_drawer_full', C.LeakDetected), fixture.char('alert_stuck_cat', C.LeakDetected)];
        const occupancy = [];
        const drawer = [];
        const topCover = [];
        SEQUENCE.forEach(step => {
            jest.advanceTimersByTime(step.after * 1000);
            fixture.change(step.dps);
            occupancy.push(fixture.value('cat', C.OccupancyDetected));
            drawer.push(fixture.value('drawer', C.ContactSensorState));
            topCover.push(fixture.value('topCover', C.ContactSensorState));
        });
        leaks.forEach(leak => {
            expect(leak.updateValue).toHaveBeenCalledTimes(1);
            expect(leak.value).toBe(0);
        });
        expect(occupancy.filter(value => value === 1)).toHaveLength(1);
        expect(drawer.filter(value => value === 1)).toHaveLength(1);
        expect(topCover.filter(value => value === 1)).toHaveLength(1);
        expect(fixture.value('cat', C.StatusFault)).toBe(0);
        expect(fixture.value('drawer', C.ContactSensorState)).toBe(0);
        expect(fixture.value('topCover', C.ContactSensorState)).toBe(0);
        expect(fixture.platform.log.debug).toHaveBeenCalledWith('Litter Box: status cleaning → standby after 90s');
        expectReadOnly(fixture);
        expect(fixture.platform.log.info).not.toHaveBeenCalled();
        expect(fixture.platform.log.warn).not.toHaveBeenCalled();
    });
});
