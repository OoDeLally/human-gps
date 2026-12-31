import type { CityConfig } from './types.ts'

export const prague: CityConfig = {
  id: 'prague',
  name: 'Prague',
  bbox: [50.035, 14.35, 50.115, 14.52],
  margin: [0.015, 0.02, 0.005, 0.02],
  survey: { region: 'CZ010', credit: 'Digital Technical Map (CUZK, City of Prague)', creditUrl: 'https://dmvs.cuzk.gov.cz/' },
  imagery: {
    url: 'https://ags.cuzk.gov.cz/arcgis1/rest/services/ORTOFOTO_WM/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 20,
    credit: 'CUZK',
    creditUrl: 'https://geoportal.cuzk.gov.cz/',
  },
  elevation: {
    exportUrl: 'https://ags.cuzk.gov.cz/arcgis2/rest/services/dmr5g/ImageServer/exportImage',
    surfaceUrl: 'https://ags.cuzk.gov.cz/arcgis2/rest/services/dmp1g/ImageServer/exportImage',
    credit: 'CUZK DMR 5G, DMP 1G',
  },
  exaggeration: 1.5,
  footbridges: [
    {
      // nábřeží Ludvíka Svobody, wide at both ends
      way: 26664179,
      left: [[-1.5, -7.8], [2.1, -6.1], [6.2, -4.4], [10.4, -3.6], [14.4, -3.3], [17.8, -3.2], [21.1, -3.9], [24.3, -5], [26.8, -6]],
      right: [[2, 5.1], [3.3, 4.2], [5.3, 2.7], [7.7, 1.7], [10.5, 1.1], [14, 0.9], [17.1, 1.5], [20, 2.5], [23.1, 3.9], [26.4, 6.1]],
    },
  ],
  famous: [
    'Václavské náměstí', 'Staroměstské náměstí', 'Karlovo náměstí', 'Vítězné náměstí', 'Malostranské náměstí',
    'Palackého náměstí', 'Jiráskovo náměstí', 'náměstí Winstona Churchilla', 'náměstí Jana Palacha',
    'Hradčanské náměstí', 'Senovážné náměstí', 'náměstí Kinských', 'Arbesovo náměstí', 'Tylovo náměstí',
    'Národní divadlo', 'Národní muzeum', 'Tančící dům', 'Rudolfinum', 'Žižkovský vysílač', 'Obecní dům',
    'Prašná brána', 'Národní technické muzeum', 'Zoo Praha', 'Letenské sady', 'Riegrovy sady', 'Stromovka',
    'Palladium', 'Nový Smíchov', 'Fortuna Arena', 'epet ARENA', 'Olšanské náměstí', 'Náměstí Míru',
  ],
}
