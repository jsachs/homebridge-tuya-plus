const BaseAccessory = require('./BaseAccessory');

// Self-cleaning litter boxes (Tuya category `msp`), built against the PetSnowy
// SNOW+ (product id bdfimkssp9ews36b). Sensors only: this type reads the
// device's reports and never sends it a command. Controls were tried and
// dropped: an air-purifier tile whose "on" meant auto clean confused people,
// and HomeKit has no real momentary button for Clean Now and the like.
//
// One HomeKit accessory carries several services, each with a fixed subtype
// so HomeKit keeps names, rooms and automations when optional services are
// toggled on or off. There is no litter-level sensor.

// DP 22 `fault` bitmap, bit 0 first.
const FAULTS = ['top_cover_fault', 'drawer_fault', 'drawer_full', 'stuck_cat', 'checking_fault', 'stay_long', 'trouble_removal'];

// Each fault in alertFaults gets its own leak sensor, named after the fault,
// so the notification says what went wrong.
const FAULT_LABELS = {
    top_cover_fault: 'Top Cover Open',
    drawer_fault: 'Drawer Open',
    drawer_full: 'Drawer Full',
    stuck_cat: 'Stuck Cat',
    checking_fault: 'Self-Check Fault',
    stay_long: 'Long Stay',
    trouble_removal: 'Recovering',
};

// DP 21 `notification` bitmap, bit 0 first. Event-like: the value stays put
// until the next event replaces it.
const NOTIFICATIONS = [
    'M_C_complete', 'A_C_complete', 'T_C_complete', 'M_C_cancel', 'M_D_complete', 'A_D_complete', 'T_D_complete',
    'empty_complete', 'weight_reset', 'checking_OK', 'key_lock', 'key_unlock', 'light_on', 'light_off',
    'cleaning_pause', 'sleep_open', 'sleep_off', 'empty_cancel', 'chang_litter'
];

// DP 24 `status` values seen on the device, in Tuya's spec, or reported for
// related models ('enpty' is the firmware's spelling). Anything else is
// logged once at debug so a live capture shows it.
const KNOWN_STATUSES = ['standby', 'pet_into', 'pet_near', 'cleaning', 'wait_clean', 'deodorization', 'sleep', 'enpty', 'empty', 'emptying'];

const DEFAULT_ALERT_FAULTS = ['drawer_full', 'stuck_cat'];
// trouble_removal (bit 6) flashes for ~2.5 s every time the drawer or top
// cover goes back in, so it must not mark the sensor as faulted.
const DEFAULT_IGNORE_FAULTS = ['trouble_removal'];
const DEFAULT_OCCUPIED_STATUSES = ['pet_into'];
const DEFAULT_FILTER_LIFE_DAYS = 30;

class LitterBoxAccessory extends BaseAccessory {
    static getCategory(Categories) {
        return Categories.SENSOR;
    }

    static decodeBitmap(value, labels) {
        if (Array.isArray(value)) return value.map(label => String(label)).filter(label => labels.includes(label));
        const bits = LitterBoxAccessory.bitmapValue(value);
        if (bits === null) return null;
        return labels.filter((label, bit) => bits & (1 << bit));
    }

    // LAN reports bitmaps as numbers; be lenient with numeric strings too.
    static bitmapValue(value) {
        if (typeof value === 'number') return Number.isInteger(value) && value >= 0 ? value : null;
        if (typeof value === 'string' && /^\s*\d+\s*$/.test(value)) return parseInt(value, 10);
        return null;
    }

    _registerPlatformAccessory() {
        this._readConfig();
        this._reconcileServices();
        super._registerPlatformAccessory();
    }

    _readConfig() {
        if (this._configured) return;
        this._configured = true;

        const context = this.device.context;
        const dp = (option, fallback) => this._getCustomDP(context[option]) || fallback;
        this.dpNotification = dp('dpNotification', '21');
        this.dpFault = dp('dpFault', '22');
        this.dpStatus = dp('dpStatus', '24');
        this.dpFilterDays = dp('dpFilterDays', '102');

        this.alertFaults = this._faultList('alertFaults', DEFAULT_ALERT_FAULTS);
        this.ignoreFaults = this._faultList('ignoreFaults', DEFAULT_IGNORE_FAULTS);
        this.occupiedStatuses = this._stringList(context.occupiedStatuses, DEFAULT_OCCUPIED_STATUSES);
        const filterLifeDays = this._coerceNumber(context.filterLifeDays, DEFAULT_FILTER_LIFE_DAYS);
        this.filterLifeDays = filterLifeDays > 0 ? filterLifeDays : DEFAULT_FILTER_LIFE_DAYS;

        this.wants = {
            filter: this._coerceBoolean(context.showFilter, false),
            drawer: !this._coerceBoolean(context.noDrawerSensor, false),
            topCover: !this._coerceBoolean(context.noCoverSensor, false),
        };

        this._watchedDps = [this.dpFault, this.dpStatus, this.dpFilterDays];
        this._reportedUnknownStatuses = new Set();
    }

    // Lists come as arrays from the Homebridge UI and sometimes as a
    // comma-separated string from a hand-edited config. An empty list keeps
    // the default: the UI can save one without the user meaning to switch the
    // drawer-full alert off.
    _stringList(value, defaults) {
        const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
        const items = list.map(item => String(item).trim().toLowerCase()).filter(item => item);
        return items.length ? items : defaults;
    }

    // Faults can be named (`drawer_full`) or given as their bit number. A name
    // the device doesn't have is a config mistake worth one warning, not a crash.
    _faultList(option, defaults) {
        const names = this._stringList(this.device.context[option], defaults);
        return names.reduce((faults, name) => {
            if (FAULTS.includes(name)) faults.push(name);
            else if (/^\d+$/.test(name) && FAULTS[parseInt(name, 10)]) faults.push(FAULTS[parseInt(name, 10)]);
            else this.log.warn(`${this.device.context.name}: ignoring unknown fault "${name}" in ${option}; known faults are ${FAULTS.join(', ')}.`);
            return faults;
        }, []);
    }

    _reconcileService(type, subtype, name, wanted) {
        let service = this.accessory.getServiceById(type, subtype);
        if (wanted) {
            if (service) this._checkServiceName(service, name);
            else service = this.accessory.addService(type, name, subtype);
            return service;
        }
        if (service) this.accessory.removeService(service);
        return null;
    }

    _reconcileServices() {
        const {Service} = this.hap;
        const {name} = this.device.context;

        const services = {
            cat: this._reconcileService(Service.OccupancySensor, 'cat', name + ' Cat', true),
            drawer: this._reconcileService(Service.ContactSensor, 'drawer', name + ' Drawer', this.wants.drawer),
            topCover: this._reconcileService(Service.ContactSensor, 'topCover', name + ' Top Cover', this.wants.topCover),
            filter: this._reconcileService(Service.FilterMaintenance, 'filter', name + ' Filter', this.wants.filter),
        };
        const alerts = {};
        FAULTS.forEach(fault => {
            alerts[fault] = this._reconcileService(Service.LeakSensor, 'alert_' + fault, name + ' ' + FAULT_LABELS[fault], this.alertFaults.includes(fault));
        });

        if (services.cat.setPrimaryService) services.cat.setPrimaryService(true);

        // A cached accessory can carry services this class no longer adds: the
        // earlier LitterBox build's air-purifier tile, light and switches, its
        // single `alert` leak sensor, or services from a type configured before.
        const kept = Object.values(services).concat(Object.values(alerts)).filter(service => service);
        const managed = [Service.AirPurifier, Service.FilterMaintenance, Service.OccupancySensor, Service.LeakSensor,
            Service.ContactSensor, Service.Lightbulb, Service.Switch, Service.AirQualitySensor].map(type => type.UUID);
        (this.accessory.services || [])
            .filter(service => managed.includes(service.UUID) && !kept.includes(service))
            .forEach(service => this.accessory.removeService(service));

        return {...services, alerts};
    }

    _registerCharacteristics(dps) {
        this._readConfig();
        const services = this._reconcileServices();
        const {Characteristic} = this.hap;

        this._lastFaults = this._faults(dps) || [];
        this._lastAlerts = this._alerts(this._lastFaults);
        this._lastStatus = this._status(dps);
        this._lastStatusAt = Date.now();
        this._noteStatus(this._lastStatus);
        if (this._lastFaults.length) this.log.debug(`${this.device.context.name}: faults at startup: ${this._lastFaults.join(', ')}`);
        if (this._lastAlerts.length) this.log.info(`${this.device.context.name}: alert raised: ${this._lastAlerts.join(', ')}`);

        this._bindings = [];
        const bind = (service, type, read) => {
            const characteristic = service.getCharacteristic(type)
                .updateValue(read(dps))
                .onGet(() => read(this.getStateAsync(this._watchedDps)));
            this._bindings.push({characteristic, read});
        };

        bind(services.cat, Characteristic.OccupancyDetected, state => this._occupancy(state));
        bind(services.cat, Characteristic.StatusFault, state => this._statusFault(state));
        Object.entries(services.alerts).forEach(([fault, service]) => {
            if (service) bind(service, Characteristic.LeakDetected, state => this._leakDetected(state, fault));
        });
        if (services.drawer) bind(services.drawer, Characteristic.ContactSensorState, state => this._contact(state, 'drawer_fault'));
        if (services.topCover) bind(services.topCover, Characteristic.ContactSensorState, state => this._contact(state, 'top_cover_fault'));
        if (services.filter) {
            bind(services.filter, Characteristic.FilterChangeIndication, state => this._filterChangeIndication(state));
            bind(services.filter, Characteristic.FilterLifeLevel, state => this._filterLifeLevel(state));
        }

        this.device.on('change', (changes, state) => this._onChange(changes || {}, state || this.device.state));
    }

    _onChange(changes, state) {
        const {name} = this.device.context;

        if (Object.prototype.hasOwnProperty.call(changes, this.dpNotification)) {
            const events = LitterBoxAccessory.decodeBitmap(changes[this.dpNotification], NOTIFICATIONS);
            this.log.debug(`${name}: notification ${JSON.stringify(changes[this.dpNotification])} → ${events ? (events.join(', ') || 'none') : 'unrecognised'}`);
        }

        if (Object.prototype.hasOwnProperty.call(changes, this.dpStatus)) {
            const status = this._status(state);
            if (status !== this._lastStatus) {
                const seconds = Math.round((Date.now() - this._lastStatusAt) / 1000);
                this.log.debug(`${name}: status ${this._lastStatus || 'unknown'} → ${status || 'unknown'} after ${seconds}s`);
                this._lastStatus = status;
                this._lastStatusAt = Date.now();
                this._noteStatus(status);
            }
        }

        if (Object.prototype.hasOwnProperty.call(changes, this.dpFault)) {
            const faults = this._faults(state);
            if (faults === null) {
                this.log.debug(`${name}: ignoring unrecognised fault value ${JSON.stringify(changes[this.dpFault])}`);
            } else {
                if (faults.join() !== this._lastFaults.join()) {
                    this.log.debug(`${name}: faults ${JSON.stringify(changes[this.dpFault])} → ${faults.join(', ') || 'none'} (was ${this._lastFaults.join(', ') || 'none'})`);
                }
                this._lastFaults = faults;
                const alerts = this._alerts(faults);
                const raised = alerts.filter(fault => !this._lastAlerts.includes(fault));
                const cleared = this._lastAlerts.filter(fault => !alerts.includes(fault));
                if (raised.length) this.log.info(`${name}: alert raised: ${raised.join(', ')}`);
                if (cleared.length) this.log.info(`${name}: alert cleared: ${cleared.join(', ')}`);
                this._lastAlerts = alerts;
            }
        }

        this._bindings.forEach(({characteristic, read}) => {
            const value = read(state);
            if (characteristic.value !== value) characteristic.updateValue(value);
        });
    }

    _noteStatus(status) {
        if (status === null || KNOWN_STATUSES.includes(status) || this.occupiedStatuses.includes(status)) return;
        if (this._reportedUnknownStatuses.has(status)) return;
        this._reportedUnknownStatuses.add(status);
        this.log.debug(`${this.device.context.name}: unrecognised status "${status}"`);
    }

    _status(state) {
        const value = state[this.dpStatus];
        if (value === undefined || value === null || value === '') return null;
        return String(value).trim().toLowerCase();
    }

    _faults(state) {
        const value = state[this.dpFault];
        if (value === undefined || value === null) return [];
        return LitterBoxAccessory.decodeBitmap(value, FAULTS);
    }

    // The last good decoding wins over a value we can't read, so a malformed
    // report can't clear a raised alert.
    _currentFaults(state) {
        const faults = this._faults(state);
        return faults === null ? (this._lastFaults || []) : faults;
    }

    _alerts(faults) {
        return faults.filter(fault => this.alertFaults.includes(fault));
    }

    _occupancy(state) {
        const {OccupancyDetected} = this.hap.Characteristic;
        return this.occupiedStatuses.includes(this._status(state)) ? OccupancyDetected.OCCUPANCY_DETECTED : OccupancyDetected.OCCUPANCY_NOT_DETECTED;
    }

    _statusFault(state) {
        const {StatusFault} = this.hap.Characteristic;
        const faulted = this._currentFaults(state).some(fault => !this.ignoreFaults.includes(fault));
        return faulted ? StatusFault.GENERAL_FAULT : StatusFault.NO_FAULT;
    }

    _leakDetected(state, fault) {
        const {LeakDetected} = this.hap.Characteristic;
        return this._currentFaults(state).includes(fault) ? LeakDetected.LEAK_DETECTED : LeakDetected.LEAK_NOT_DETECTED;
    }

    _contact(state, fault) {
        const {ContactSensorState} = this.hap.Characteristic;
        return this._currentFaults(state).includes(fault) ? ContactSensorState.CONTACT_NOT_DETECTED : ContactSensorState.CONTACT_DETECTED;
    }

    _filterDays(state) {
        const days = this._coerceNumber(state[this.dpFilterDays], null);
        return days === null ? null : Math.max(0, days);
    }

    _filterChangeIndication(state) {
        const {FilterChangeIndication} = this.hap.Characteristic;
        return this._filterDays(state) === 0 ? FilterChangeIndication.CHANGE_FILTER : FilterChangeIndication.FILTER_OK;
    }

    _filterLifeLevel(state) {
        const days = this._filterDays(state);
        if (days === null) return 100;
        return Math.min(100, Math.round(100 * days / this.filterLifeDays));
    }
}

LitterBoxAccessory.FAULTS = FAULTS;
LitterBoxAccessory.NOTIFICATIONS = NOTIFICATIONS;

module.exports = LitterBoxAccessory;
