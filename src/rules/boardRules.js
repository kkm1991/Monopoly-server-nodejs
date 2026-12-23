export const railroads = [5, 15, 25, 35];
export const nearestCell = (current) => {
    for (const r of railroads) {
        if (r > current) {
            return r;
        }
    }
    return railroads[0]; // wrap around
};
export const utilities = [12, 28];
export const nearestUtility = (current) => {
    for (const u of utilities) {
        if (u > current) {
            return u;
        }
    }
    return utilities[0]; // wrap around
};
