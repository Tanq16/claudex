const THEMES = {
    taro: 'Taro', 'earl-grey': 'Earl Grey', cortado: 'Cortado', 'flat-white': 'Flat White', merlot: 'Merlot', bourbon: 'Bourbon',
    tonic: 'Tonic', matcha: 'Matcha', chai: 'Chai', espresso: 'Espresso', stout: 'Stout', ristretto: 'Ristretto',
    poison: 'Poison', slushie: 'Slushie', rose: 'Rosé', 'strawberry-milk': 'Strawberry Milk', ramune: 'Ramune', ube: 'Ube',
};

const applyTheme = (name) => {
    if (name in THEMES) document.documentElement.dataset.theme = name;
    document.querySelector('meta[name=theme-color]').content = getComputedStyle(document.documentElement).getPropertyValue('--c-ground').trim();
};
applyTheme(localStorage.getItem('claudex.theme'));
