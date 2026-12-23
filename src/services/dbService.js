import { Pool } from 'pg';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Try multiple locations for .env files to support both local and production layouts
const envLocations = [
    path.join(process.cwd(), '.env'),
    path.join(process.cwd(), '.env.local'),
    path.join(process.cwd(), '../monopoloy-project/.env.local'),
    path.join(__dirname, '../../.env'),
];
for (const location of envLocations) {
    if (fs.existsSync(location)) {
        dotenv.config({ path: location });
        console.log(`✅ Loaded environment from: ${location}`);
        break;
    }
}
const databaseUrl = process.env.DATABASE_URL?.includes('?')
    ? `${process.env.DATABASE_URL}&sslmode=require`
    : `${process.env.DATABASE_URL}?sslmode=require`;
export const pool = new Pool({
    connectionString: databaseUrl,
    ssl: { rejectUnauthorized: false }
});
// Detect production domain or fallback to localhost
const DEFAULT_API_URL = process.env.NODE_ENV === 'production'
    ? "https://myanmarpoly.online"
    : "http://localhost:3000";
const CLIENT_API_URL = process.env.CLIENT_API_URL || DEFAULT_API_URL;
export const updatePlayerStats = async (winner, players, gameId) => {
    try {
        const response = await fetch(`${CLIENT_API_URL}/api/player-stats`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "x-api-key": process.env.SERVER_API_KEY || ""
            },
            body: JSON.stringify({ winner, players, gameId }),
        });
        if (!response.ok) {
            console.error("Failed to update player stats:", await response.text());
        }
        else {
            const result = await response.json();
            if (result.skipped) {
                console.log(`\u23ed\ufe0f Player stats update skipped: ${result.message}`);
            }
            else {
                console.log("\u2705 Player stats updated in database");
            }
        }
    }
    catch (error) {
        console.error("\u274c Error updating player stats:", error);
    }
};
export const fetchPlayerWins = async (uid) => {
    const url = `${CLIENT_API_URL}/api/player-stats?uid=${uid}`;
    try {
        console.log(`📡 Fetching wins from: ${url}`);
        const response = await fetch(url, {
            headers: {
                "x-api-key": process.env.SERVER_API_KEY || ""
            }
        });
        if (!response.ok) {
            console.error(`❌ API error (${response.status}) fetching stats for ${uid}:`, await response.text());
            return 0;
        }
        const data = await response.json();
        console.log(`✅ Fetched wins for ${uid}: ${data.wins || 0}`);
        return data.wins || 0;
    }
    catch (error) {
        console.error(`❌ Network error fetching wins from ${url}:`, error);
        return 0;
    }
};
export const getPlayerCoins = async (uid) => {
    const url = `${CLIENT_API_URL}/api/player-economy?uid=${uid}`;
    try {
        const response = await fetch(url, {
            headers: {
                "x-api-key": process.env.SERVER_API_KEY || ""
            }
        });
        if (!response.ok)
            return 0;
        const data = await response.json();
        return data.coins || 0;
    }
    catch (error) {
        console.error(`❌ Network error fetching coins from ${url}:`, error);
        return 0;
    }
};
export const deductCoins = async (uid, amount) => {
    try {
        const res = await pool.query(`
      UPDATE users 
      SET coins = coins - $1
      WHERE id = $2 AND coins >= $1
      RETURNING coins;
    `, [amount, uid]);
        if (res.rowCount && res.rowCount > 0) {
            console.log(`\ud83e\ude99 Deducted ${amount} coins from ${uid}. New balance: ${res.rows[0].coins}`);
            return true;
        }
        return false;
    }
    catch (err) {
        console.error(`\u274c Failed to deduct coins from ${uid}:`, err);
        return false;
    }
};
/**
 * Fetches the economy record and returns `null` on any HTTP/network failure so
 * callers that must preserve existing valid state can distinguish a failure
 * from a legitimate all-default record.
 */
export const fetchPlayerEconomyOrNull = async (uid) => {
    const url = `${CLIENT_API_URL}/api/player-economy?uid=${uid}`;
    try {
        console.log(`📡 Fetching economy from: ${url}`);
        const response = await fetch(url, {
            headers: {
                "x-api-key": process.env.SERVER_API_KEY || ""
            }
        });
        if (!response.ok) {
            console.error(`❌ API error (${response.status}) fetching economy for ${uid}:`, await response.text());
            return null;
        }
        const data = await response.json();
        if (!data || typeof data !== "object") {
            console.error(`❌ Invalid economy response for ${uid}`);
            return null;
        }
        console.log(`✅ Fetched economy for ${uid}: ${data.coins} coins, skin: ${data.dice_skin}`);
        return data;
    }
    catch (error) {
        console.error(`❌ Network error fetching economy from ${url}:`, error);
        return null;
    }
};
export const fetchPlayerEconomy = async (uid) => {
    const data = await fetchPlayerEconomyOrNull(uid);
    if (data)
        return data;
    return { coins: 0, gems: 0, dice_skin: 'default', board_theme: 'default', avatar: 'default', effect: 'default' };
};
export const rewardPlayers = async (winnerUid, players, coinsCost = 50, originalPlayerCount) => {
    try {
        // Use original player count if provided (for accurate prize pool when players leave)
        const playerCount = originalPlayerCount || players.length;
        const winnerReward = playerCount * coinsCost;
        for (const p of players) {
            if (p.uid === winnerUid) {
                await pool.query(`
          UPDATE users 
          SET coins = coins + $1
          WHERE id = $2
        `, [winnerReward, p.uid]);
                console.log(`💰 Awarded ${winnerReward} coins to winner ${p.name}`);
            }
            // Note: Losers don't get deducted here - coins were already deducted at game start
        }
        return { winnerReward, participantReward: 0 };
    }
    catch (err) {
        console.error("Failed to reward players:", err);
        return { winnerReward: 0, participantReward: 0 };
    }
};
