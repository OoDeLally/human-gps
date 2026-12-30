import type { CityConfig } from './types.ts'

export const prague: CityConfig = {
  id: 'prague',
  name: 'Prague',
  bbox: [50.035, 14.35, 50.115, 14.52],
  margin: [0.015, 0.02, 0.005, 0.02],
  imagery: {
    url: 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 20,
    credit: 'CUZK',
    creditUrl: 'https://geoportal.cuzk.gov.cz/',
  },
  elevation: {
    exportUrl: 'https://ags.cuzk.gov.cz/arcgis2/rest/services/dmr5g/ImageServer/exportImage',
    credit: 'CUZK DMR 5G',
  },
  exaggeration: 1.5,
  famous: [
    'Václavské náměstí', 'Staroměstské náměstí', 'Karlovo náměstí', 'Vítězné náměstí', 'Malostranské náměstí',
    'Palackého náměstí', 'Jiráskovo náměstí', 'náměstí Winstona Churchilla', 'náměstí Jana Palacha',
    'Hradčanské náměstí', 'Senovážné náměstí', 'náměstí Kinských', 'Arbesovo náměstí', 'Tylovo náměstí',
    'Národní divadlo', 'Národní muzeum', 'Tančící dům', 'Rudolfinum', 'Žižkovský vysílač', 'Obecní dům',
    'Prašná brána', 'Národní technické muzeum', 'Zoo Praha', 'Letenské sady', 'Riegrovy sady', 'Stromovka',
    'Palladium', 'Nový Smíchov', 'Fortuna Arena', 'epet ARENA', 'Olšanské náměstí', 'Náměstí Míru',
  ],
}
