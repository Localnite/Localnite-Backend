// How much holiday snow the game servers this backend starts put on the map (Season 7: Reboot's -SNOW_LEVEL, 0 = none, 1 = all of it).
//
// The level follows the calendar: Base until the ramp starts (1 November), rising evenly to Max at the end of the ramp (1 December = the fill date),
// Max until melting begins (25 December), then falling evenly back to Base by 1 January. Everything is in config.json under matchmaking.Snow:
//   "Snow": { "Enabled": true, "Base": 0, "Max": 1, "RampStart": "11-01", "RampEnd": "12-01", "MeltStart": "12-25" }
// RampEnd and MeltStart are separate on purpose: the map can be fully snowed weeks before it starts to melt.
// A server only acts on it where the map has the snow actor (Season 7); other builds ignore the argument.

const DEFAULTS = { Enabled: true, Base: 0, Max: 1, RampStart: "11-01", RampEnd: "12-01", MeltStart: "12-25" };

function clamp01(value) {
    return Math.min(1, Math.max(0, value));
}

// "MM-DD" in the given year, local midnight
function dayOf(year, monthDay) {
    const [month, day] = String(monthDay).split("-").map(Number);

    if (!month || !day) return null;

    return new Date(year, month - 1, day);
}

function settings(matchmakingConfig) {
    return { ...DEFAULTS, ...((matchmakingConfig && matchmakingConfig.Snow) || {}) };
}

// measured in calendar time (local clock readings), so a clock change during a ramp does not shift it by an hour
const clock = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());

// the snow level for a date, or null when snow is turned off
function snowLevel(date, matchmakingConfig) {
    const cfg = settings(matchmakingConfig);

    if (cfg.Enabled === false) return null;

    const base = clamp01(Number(cfg.Base) || 0);
    const max = clamp01(cfg.Max === undefined ? 1 : Number(cfg.Max));
    const start = dayOf(date.getFullYear(), cfg.RampStart);
    const fill = dayOf(date.getFullYear(), cfg.RampEnd);
    const melt = dayOf(date.getFullYear(), cfg.MeltStart);
    const reset = new Date(date.getFullYear() + 1, 0, 1); // always Base again on 1 January

    if (!start || !fill || fill <= start) return base;
    if (date < start) return base;
    if (date < fill)
        return base + (max - base) * ((clock(date) - clock(start)) / (clock(fill) - clock(start)));

    // a missing or nonsensical melt date keeps the old behaviour: Max from the fill date until 1 January
    if (!melt || melt <= fill) return max;
    if (date < melt) return max;
    if (date >= reset) return base;

    // the melt: Max when it begins, falling evenly to Base by 1 January
    return max + (base - max) * ((clock(date) - clock(melt)) / (clock(reset) - clock(melt)));
}

// the game argument for a server started now (empty when turned off)
function snowArgs(matchmakingConfig, date = new Date()) {
    const level = snowLevel(date, matchmakingConfig);

    return level === null ? [] : [`-SNOW_LEVEL=${level.toFixed(3)}`];
}

module.exports = { snowLevel, snowArgs, DEFAULTS };
