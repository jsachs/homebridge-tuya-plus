'use strict';

const LitterBoxAccessory = require('../lib/LitterBoxAccessory');
const {HAP, makeInstance, makeMockCharacteristic, makeMockService} = require('./support/mocks');

const {Characteristic: C, Service: S} = HAP;
const idle = {'22': 0, '24': 'standby'};
const defaultServices = ['alert_drawer_full', 'alert_stuck_cat', 'cat', 'drawer', 'topCover'];

function makeLitterBox(state = idle, config = {}, cached = []) {
    const {instance, device, accessory, platform} = makeInstance(LitterBoxAccessory, state, {name: 'Litter Box', ...config});
    const services = [...cached];
    accessory.addService.mockImplementation((type, name, subtype) => {
        const service = {...makeMockService(type.UUID), displayName: name, subtype, chars: new Map()};
        service.getCharacteristic.mockImplementation(characteristic => {
            if (!service.chars.has(characteristic)) service.chars.set(characteristic, makeMockCharacteristic());
            return service.chars.get(characteristic);
        });
        services.push(service);
        return service;
    });
    accessory.getServiceById.mockImplementation((type, subtype) =>
        services.find(service => service.UUID === type.UUID && service.subtype === subtype));
    accessory.removeService.mockImplementation(service => services.splice(services.indexOf(service), 1));

    const register = () => {
        device.once.mock.calls.find(([event]) => event === 'change')[1]();
    };
    instance._registerPlatformAccessory();
    register();
    const onChange = device.on.mock.calls.find(([event]) => event === 'change')[1];
    const change = updates => {
        Object.assign(device.state, updates);
        onChange(updates, device.state);
    };
    const service = subtype => services.find(candidate => candidate.subtype === subtype);
    const characteristic = (subtype, type) => service(subtype).getCharacteristic(type);
    const value = (subtype, type) => characteristic(subtype, type).value;
    const read = (subtype, type) => characteristic(subtype, type).onGet.mock.calls[0][0]();
    return {device, platform, services, service, characteristic, value, read, change};
}

test('registers five read-only services with stable subtypes', () => {
    const box = makeLitterBox();
    expect(box.services.map(service => service.subtype).sort()).toEqual(defaultServices);
    expect(box.service('cat').UUID).toBe(S.OccupancySensor.UUID);
    expect(box.service('cat').setPrimaryService).toHaveBeenCalledWith(true);
    expect(box.service('alert_drawer_full').displayName).toBe('Litter Box Drawer Full');
    expect(box.service('alert_stuck_cat').displayName).toBe('Litter Box Stuck Cat');
    box.change({'22': 12, '24': 'pet_into'});
    expect(box.device.update).not.toHaveBeenCalled();
    for (const service of box.services) {
        for (const characteristic of service.chars.values()) {
            expect(characteristic.onSet).not.toHaveBeenCalled();
        }
    }
});

test('retains cached services and removes only obsolete LitterBox services', () => {
    const before = makeLitterBox();
    const filter = {...makeMockService(S.FilterMaintenance.UUID), subtype: 'filter'};
    const info = makeMockService(S.AccessoryInformation.UUID);
    const box = makeLitterBox(idle, {alertFaults: ['stuck_cat'], noDrawerSensor: 'true'}, [...before.services, filter, info]);
    expect(box.services).toEqual([before.service('cat'), before.service('topCover'), before.service('alert_stuck_cat'), info]);
});

test('replays the drawer and cover transitions captured over LAN', () => {
    const box = makeLitterBox();
    for (const [mask, drawer, cover, fault] of [
        [2, 1, 0, 1], [64, 0, 0, 0], [0, 0, 0, 0],
        [1, 0, 1, 1], [64, 0, 0, 0], [0, 0, 0, 0],
    ]) {
        box.change({'22': mask});
        expect(box.value('drawer', C.ContactSensorState)).toBe(drawer);
        expect(box.value('topCover', C.ContactSensorState)).toBe(cover);
        expect(box.value('cat', C.StatusFault)).toBe(fault);
        expect(box.value('alert_drawer_full', C.LeakDetected)).toBe(0);
        expect(box.value('alert_stuck_cat', C.LeakDetected)).toBe(0);
    }
});

test('replays occupancy and cleaning status without changing the fault sensors', () => {
    const box = makeLitterBox();
    const drawer = box.characteristic('drawer', C.ContactSensorState);
    drawer.updateValue.mockClear();
    for (const [status, occupancy] of [['pet_into', 1], ['standby', 0], ['cleaning', 0], ['standby', 0]]) {
        box.change({'24': status});
        expect(box.value('cat', C.OccupancyDetected)).toBe(occupancy);
        expect(box.read('cat', C.OccupancyDetected)).toBe(occupancy);
    }
    expect(drawer.updateValue).not.toHaveBeenCalled();
});

test('applies and clears the two alert bits independently, including combined faults', () => {
    const box = makeLitterBox({'22': 4, '24': 'standby'});
    for (const [mask, full, stuck] of [[4, 1, 0], ['12', 1, 1], [8, 0, 1], [0, 0, 0]]) {
        box.change({'22': mask});
        expect(box.value('alert_drawer_full', C.LeakDetected)).toBe(full);
        expect(box.value('alert_stuck_cat', C.LeakDetected)).toBe(stuck);
        expect(box.value('cat', C.StatusFault)).toBe(full || stuck);
    }
});

test('honors DP overrides and sensor options', () => {
    const box = makeLitterBox({'30': 16, '40': 'inside'}, {
        dpFault: 30, dpStatus: '40', occupiedStatuses: 'Inside', alertFaults: '4, drawer_full', ignoreFaults: ['checking_fault'],
        noCoverSensor: true,
    });
    expect(box.service('topCover')).toBeUndefined();
    expect(box.service('alert_stuck_cat')).toBeUndefined();
    expect(box.read('cat', C.OccupancyDetected)).toBe(1);
    expect(box.read('cat', C.StatusFault)).toBe(0);
    expect(box.read('alert_checking_fault', C.LeakDetected)).toBe(1);
    expect(box.value('alert_drawer_full', C.LeakDetected)).toBe(0);
});

test('warns once and keeps the default alerts when all configured alert names are invalid', () => {
    const box = makeLitterBox(idle, {alertFaults: ['typo', '9']});
    expect(box.services.map(service => service.subtype).sort()).toEqual(defaultServices);
    expect(box.platform.log.warn).toHaveBeenCalledTimes(1);
});

test('shows No Response until the corresponding data point arrives', () => {
    const box = makeLitterBox({});
    expect(box.value('cat', C.OccupancyDetected)).toMatchObject({hapStatus: -70402});
    expect(box.value('alert_drawer_full', C.LeakDetected)).toMatchObject({hapStatus: -70402});
    expect(() => box.read('drawer', C.ContactSensorState)).toThrow(expect.objectContaining({hapStatus: -70402}));
    box.change({'24': 'pet_into'});
    expect(box.value('cat', C.OccupancyDetected)).toBe(1);
    expect(box.value('topCover', C.ContactSensorState)).toMatchObject({hapStatus: -70402});
    box.change({'22': 4});
    expect(box.value('alert_drawer_full', C.LeakDetected)).toBe(1);
    expect(box.value('topCover', C.ContactSensorState)).toBe(0);
});

test.each([null, false, '', '-1', 1.5, 0x100000000, 'bad'])('a malformed bitmap (%p) never reports an all-clear', raw => {
    const box = makeLitterBox({'22': 4, '24': 'standby'});
    box.change({'22': raw});
    expect(box.value('alert_drawer_full', C.LeakDetected)).toMatchObject({hapStatus: -70402});
    expect(() => box.read('alert_drawer_full', C.LeakDetected)).toThrow(expect.objectContaining({hapStatus: -70402}));
    box.change({'22': 4});
    expect(box.value('alert_drawer_full', C.LeakDetected)).toBe(1);
});

test('unknown occupancy status and disconnected reads report No Response', () => {
    const box = makeLitterBox();
    box.change({'24': 'unmapped'});
    expect(() => box.read('cat', C.OccupancyDetected)).toThrow(expect.objectContaining({hapStatus: -70402}));
    expect(box.read('cat', C.StatusFault)).toBe(0);
    box.device.connected = false;
    expect(() => box.read('alert_stuck_cat', C.LeakDetected)).toThrow(expect.objectContaining({hapStatus: -70402}));
});
