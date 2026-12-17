// The ban reasons of the game. "game" is the value of EPlayerBanReasons in the client (the profile's ban_status.banReasons); the others
// are the player report reasons the game has (Offensive Name, Harassment, Exploiting, Trade Scam, AFK) and the matchmaking ban kinds
// (teaming, team killing), which have no value in that list.
const REASONS = [
    { id: "exploiting", label: "Cheating / exploiting", game: "Exploiting", description: "Using cheats or hacks, or abusing a bug or glitch for an advantage." },
    { id: "teaming", label: "Teaming", game: "Teaming", description: "Working together with other players in a mode where that is not allowed, for example in solos." },
    { id: "harassment", label: "Harassment", game: "Harassment", description: "Harassing, threatening or insulting other players, in chat, voice or in game." },
    { id: "trade_scamming", label: "Trade scamming", game: "TradeScamming", description: "Scamming other players out of items, gifts or accounts." },
    { id: "afk_leeching", label: "AFK / leeching", game: "Afk_Leeching", description: "Idling, or letting others play for you, to gain rewards." },
    { id: "team_killing", label: "Team killing", game: null, description: "Killing teammates on purpose." },
    { id: "offensive_name", label: "Offensive name", game: null, description: "A username that is offensive or breaks the rules." }
];

const CUSTOM = "custom";

function find(id) {
    return REASONS.find(reason => reason.id == id) || null;
}

module.exports = { REASONS, CUSTOM, find };
