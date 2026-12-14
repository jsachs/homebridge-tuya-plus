const BaseAccessory = require('./BaseAccessory');

// PetSnowy SNOW+ fault DP 22, in the order specified by the Tuya device model.
const FAULTS = [
    ['top_cover_fault', 'Top Cover Open'],
    ['drawer_fault', 'Drawer Open'],
    ['drawer_full', 'Drawer Full'],
    ['stuck_cat', 'Stuck Cat'],
    ['checking_fault', 'Self-Check Fault'],
    ['stay_long', 'Long Stay'],
    ['trouble_removal', 'Recovering'],
];
const UNOCCUPIED_STATUSES = ['standby', 'pet_near', 'wait_clean', 'cleaning', 'deodorization', 'sleep', 'enpty', 'empty', 'emptying'];

function configList(value) {
    const items = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    return items.map(item => String(item).trim().toLowerCase()).filter(Boolean);
}

function faultMask(value) {
    if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
    if (Number.isInteger(value) && value >= 0 && value <= 0xffffffff) return value;
}

class LitterBoxAccessory extends BaseAccessory {
    static getCategory(Categories) {
        return Categories.SENSOR;
    }

    _registerPlatformAccessory() {
        this._reconcileServices();
        super._registerPlatformAccessory();
    }

    _faultOptions(option, defaults) {
        const {name} = this.device.context;
        const bits = new Set();
        const unknown = [];
        for (const item of configList(this.device.context[option])) {
            const bit = /^\d+$/.test(item) ? Number(item) : FAULTS.findIndex(([code]) => code === item);
            if (FAULTS[bit]) bits.add(bit);
            else unknown.push(item);
        }
        if (unknown.length) this.log.warn(`${name}: ignoring unknown ${option} entries: ${unknown.join(', ')}`);
        return bits.size ? bits : new Set(defaults);
    }

    _reconcileService(type, subtype, suffix, enabled = true) {
        const service = this.accessory.getServiceById(type, subtype);
        if (!enabled) {
            if (service) this.accessory.removeService(service);
            return;
        }

        const name = `${this.device.context.name} ${suffix}`;
        if (!service) return this.accessory.addService(type, name, subtype);
        this._checkServiceName(service, name);
        return service;
    }

    _reconcileServices() {
        const {Service} = this.hap;
        const context = this.device.context;
        this.alertBits ??= this._faultOptions('alertFaults', [2, 3]);

        const cat = this._reconcileService(Service.OccupancySensor, 'cat', 'Cat');
        cat.setPrimaryService(true);
        const drawer = this._reconcileService(Service.ContactSensor, 'drawer', 'Drawer', !this._coerceBoolean(context.noDrawerSensor));
        const cover = this._reconcileService(Service.ContactSensor, 'topCover', 'Top Cover', !this._coerceBoolean(context.noCoverSensor));
        const alerts = FAULTS.map(([code, label], bit) =>
            this._reconcileService(Service.LeakSensor, 'alert_' + code, label, this.alertBits.has(bit)));

        // Remove the optional filter service cached by pre-release builds.
        const filter = this.accessory.getServiceById(Service.FilterMaintenance, 'filter');
        if (filter) this.accessory.removeService(filter);

        return {cat, drawer, cover, alerts};
    }

    _registerCharacteristics(dps) {
        const {Characteristic} = this.hap;
        const context = this.device.context;
        const {cat, drawer, cover, alerts} = this._reconcileServices();
        const dpFault = this._getCustomDP(context.dpFault) || '22';
        const dpStatus = this._getCustomDP(context.dpStatus) || '24';
        const occupied = configList(context.occupiedStatuses);
        if (!occupied.length) occupied.push('pet_into');

        // Bit 6 flashes when the drawer or cover is put back.
        const ignored = this._faultOptions('ignoreFaults', [6]);
        const ignoredMask = [...ignored].reduce((mask, bit) => mask | (1 << bit), 0);

        const bindings = [];
        const bind = (service, type, dp, decode) => {
            if (!service) return;
            const characteristic = service.getCharacteristic(type).onGet(() => {
                const value = decode(this.getStateAsync(dp));
                if (value === undefined) throw this._commError();
                return value;
            });
            bindings.push({dp, publish: raw => characteristic.updateValue(decode(raw) ?? this._commError())});
        };
        const bindFault = (service, type, active, normal, mask) => bind(service, type, dpFault, raw => {
            const bits = faultMask(raw);
            if (bits !== undefined) return (bits & mask) ? active : normal;
        });

        const {OccupancyDetected, StatusFault, LeakDetected, ContactSensorState} = Characteristic;
        bind(cat, OccupancyDetected, dpStatus, raw => {
            if (typeof raw !== 'string' && typeof raw !== 'number') return;
            const status = String(raw).trim().toLowerCase();
            if (occupied.includes(status)) return OccupancyDetected.OCCUPANCY_DETECTED;
            if (UNOCCUPIED_STATUSES.includes(status) || status === 'pet_into') return OccupancyDetected.OCCUPANCY_NOT_DETECTED;
        });
        bindFault(cat, StatusFault, StatusFault.GENERAL_FAULT, StatusFault.NO_FAULT, ~ignoredMask);
        bindFault(cover, ContactSensorState, ContactSensorState.CONTACT_NOT_DETECTED, ContactSensorState.CONTACT_DETECTED, 1 << 0);
        bindFault(drawer, ContactSensorState, ContactSensorState.CONTACT_NOT_DETECTED, ContactSensorState.CONTACT_DETECTED, 1 << 1);
        alerts.forEach((service, bit) =>
            bindFault(service, LeakDetected, LeakDetected.LEAK_DETECTED, LeakDetected.LEAK_NOT_DETECTED, 1 << bit));

        for (const {dp, publish} of bindings) publish(dps[dp]);
        this.device.on('change', changes => {
            for (const {dp, publish} of bindings) {
                if (Object.prototype.hasOwnProperty.call(changes, dp)) publish(changes[dp]);
            }
        });
    }
}

module.exports = LitterBoxAccessory;
