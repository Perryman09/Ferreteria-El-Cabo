-- =====================================================================================
-- ACTUALIZAR códigos de barras — Ferretería El Cabo
-- Corrige los códigos de barras según el sistema anterior: 402 productos sin código y 131 que
-- perdieron los ceros a la izquierda en Excel. Se busca cada producto por su SKU.
-- Es UNA sola consulta (sin tablas temporales): pegar TODO el archivo en Supabase → SQL Editor y Run.
-- =====================================================================================
-- Al terminar muestra los productos actualizados. Puede correrse de nuevo sin problema
-- (solo cambia los que aún no tienen el código correcto).

with fix(sku, barcode, motivo) as (
  values
    ('ABR-0030', '17501206685386', 'sin código'),  -- LIJA AL AGUA #1000 TRUPER LIAG-1000
    ('TU5706/AB-06/442', 'TU5706/AB-06/442', 'sin código'),  -- BRIDA SIN FIN 1/2"- 3/4" AC INOX AB-06--C
    ('TU5459/LIAG-120/', 'TU5459/LIAG-120/', 'sin código'),  -- LIJA AL AGUA #120 TRUPER LIAG-120
    ('TU0644/MAN-3/8N', 'TU0644/MAN-3/8N', 'sin código'),  -- MANG d/NIVEL 038 3/8" MAN-3/8N
    ('TU0655/MAN-1/2N', 'TU0655/MAN-1/2N', 'sin código'),  -- MANG d/NIVEL 050 1/2" MAN-1/2N
    ('ELE-0035', '7501206683835', 'sin código'),  -- AMARRAS PLAST 14" BLANCO CIN-5035
    ('TU5335/CLR-A/452', 'TU5335/CLR-A/452', 'sin código'),  -- ENCHUFE POLARIZ c/BRIDA CLR-A
    ('TU5449/LIMA-80/1', 'TU5449/LIMA-80/1', 'sin código'),  -- LIJA MADERA #80 TRUPER LIMA-80
    ('370534', '370534', 'sin código'),  -- TORNILLO GYPSUM NEGRO ROSCA GR 2X6 P/FINA
    ('368896', '368896', 'sin código'),  -- Alambre Recocido # 18 LIBRA
    ('368882', '368882', 'sin código'),  -- CEDAZO GALVANIZADO 5 X 5 X 36
    ('368725', '368725', 'sin código'),  -- CEMENTO CONTINENTAL
    ('368727', '368727', 'sin código'),  -- CEMENTO HOLCIM
    ('TU0017/C-3/4 x 10', 'TU0017/C-3/4 x 10', 'sin código'),  -- CINCEL 0.75 3/4"x10" C-3/4x10
    ('3M', '3M', 'sin código'),  -- CINTA REFLECTORA 3M
    ('368688', '368688', 'sin código'),  -- CLAVO CORRIENTE 2"
    ('368687', '368687', 'sin código'),  -- CLAVO CORRIENTE 3"
    ('ER0200/060712L11', 'ER0200/060712L11', 'sin código'),  -- DISCO DIAM 4.5" SEGMENTADO
    ('369292', '369292', 'sin código'),  -- EMPAQUE ARANDELA PARA MANGUERA
    ('TU8373/EST-27FV/', 'TU8373/EST-27FV/', 'sin código'),  -- ESCALERA F/VID 2BANDAS 8' EST-27FV
    ('TU0056/E-16 X 24', 'TU0056/E-16 X 24', 'sin código'),  -- ESCUADRA 16"x24" E-16 x 24
    ('TU7557/ESMA-4-1/', 'TU7557/ESMA-4-1/', 'sin código'),  -- ESMERIL ANG 4.5" 800W PROF. ESMA-4-1/2A9
    ('GEN-0005', '7501206663738', 'sin código'),  -- EXTENCION ELECTRICA 3 CONTACTOS 48045
    ('TU6689/ER-6X16/4', 'TU6689/ER-6X16/4', 'sin código'),  -- EXTENSION ELEC 6mts 6x16 AWG ER-6X16
    ('TU6602/FIPU-3/43', 'TU6602/FIPU-3/43', 'sin código'),  -- FIJA PUERTA CROMO c/GOMA FIPU-3
    ('GEN-0007', '731919252272', 'sin código'),  -- GUANTES DE AGARRE L 25227
    ('GEN-0012', '7501973707222', 'sin código'),  -- JUEGO DE LLAVES INDIVIDUALES PARA LAVABO
    ('368893', '368893', 'sin código'),  -- LAVO D/ACERO P/CONCRETO 1/2"
    ('GEN-0008', '860400301030', 'sin código'),  -- LED RECARGABLE 15 W E27
    ('TU6564/ANG-10/49', 'TU6564/ANG-10/49', 'sin código'),  -- LLAVE d/ANGULO 1/2x3/8 D/abasto ANG-10
    ('GEN-0003', '7453122939148', 'sin código'),  -- MANERAL PARA PINTAR 9" BO-198
    ('TU4702/MAN-10X1', 'TU4702/MAN-10X1', 'sin código'),  -- MANG 2CAPAS 1/2"x10mts PRETUL MAN-10x1/2P
    ('TU5432/MAN-1/2X', 'TU5432/MAN-1/2X', 'sin código'),  -- MANG REFORZ 1/2"x15mts 4C MAN-1/2X 15X
    ('TU5433/MAN-1/2X', 'TU5433/MAN-1/2X', 'sin código'),  -- MANG REFORZ 1/2"x20mts 4C MAN-1/2X 20X
    ('TU5538/MSK-3/4A/', 'TU5538/MSK-3/4A/', 'sin código'),  -- MASKIN TAPE 3/4" AZUL p/PINTAR MSK-3/4A
    ('TU0155/NP-18/170', 'TU0155/NP-18/170', 'sin código'),  -- NIVEL 18" d/2 GOTAS NP-18
    ('TU5621/SM-006/49', 'TU5621/SM-006/49', 'sin código'),  -- PERA p/TANK KORKY AZUL PVC 2" SM-006
    ('TU7020/PTI-300P/', 'TU7020/PTI-300P/', 'sin código'),  -- PINZA POLO A TIERRA 300A PTI-300P PRETUL
    ('TU2569/TP-5M/185', 'TU2569/TP-5M/185', 'sin código'),  -- PIOCHA 5.0 Lbs c/MANGO TP-5M
    ('368830', '368830', 'sin código'),  -- PLASTICO NEGRO MTS
    ('TU5394/MUL-6/471', 'TU5394/MUL-6/471', 'sin código'),  -- REGLETA 6Ent 15AmP MUL-6
    ('GEN-0004', '7501206698969', 'sin código'),  -- SAPO PVC 2" SA-006
    ('TU1052/SIL-85T/17', 'TU1052/SIL-85T/17', 'sin código'),  -- SELLAD 100% SIL TRA.85gr SIL-85T
    ('TU3803/STD-18/18', 'TU3803/STD-18/18', 'sin código'),  -- SERRUCHO 18" DORADO 9dts STD-18
    ('GEN-0009', '8420118077374', 'sin código'),  -- set o juego para pintar 5 pzs
    ('368602', '368602', 'sin código'),  -- SOLDADURA 6011
    ('368612', '368612', 'sin código'),  -- SOLDADURA 6011 ECAELECTRODOS
    ('368607', '368607', 'sin código'),  -- SOLDADURA 6013
    ('TU0859/TB-19/183', 'TU0859/TB-19/183', 'sin código'),  -- TIJERA 19" p/PODAR TUBULAR TB-19
    ('GEN-0006', '607766877992', 'sin código'),  -- TOALLA MICROFIBRA 877990
    ('TU5321/COSO-DA', 'TU5321/COSO-DA', 'sin código'),  -- TOMA DOBLE POLAR. COSO-DA
    ('368689', '368689', 'sin código'),  -- TORNILLO GYPSUM NEGRO 2X6 P/FINA
    ('368601', '368601', 'sin código'),  -- TRABA PARA PUERTA
    ('369266', '369266', 'sin código'),  -- VARILLA DEFORMADA 3/8
    ('TU0300/BAV-1/8/1', 'TU0300/BAV-1/8/1', 'sin código'),  -- BROCA HSS 013 1/8" BAV-1/8
    ('TU7883/MSK-1/2A/', 'TU7883/MSK-1/2A/', 'sin código'),  -- MASKING TAPE 1/2"x50mts AZUL MSK-1/2A
    ('368859', '368859', 'sin código'),  -- TORNILLO GYPSUM NEGRO 2 X 6 P/BROCA X UNIDAD
    ('368860', '368860', 'sin código'),  -- TORNILLO GYPSUM NEGRO 2 X 6 P/FINA X UNIDAD
    ('CON-0004', '7441105608181', 'sin código'),  -- FASTYL BLANCO GLN 545-000 SUR
    ('CON-0005', '7441105608396', 'sin código'),  -- FASTYL GRIS GLN 545-720 SUR
    ('CON-0003', '7441105608242', 'sin código'),  -- FASTYL ROJO TEJA GLN 545-321 SUR
    ('CON-0002', '7441105609638', 'sin código'),  -- TAPAGOTERA IMPERFAST BLANCO 1/4 GLN 405-000 SUR
    ('PIN-0013', '769409148224', 'sin código'),  -- PINTURA ANTICORROSIVA INDUST NEGRO GLN 9109 MODELO
    ('PIN-0015', '769409148217', 'sin código'),  -- PINTURA ANTICORROSIVA INDUST ROJO OXIDO GLN 9100 MODELO
    ('SEG-0001', '6976403331567', 'sin código'),  -- MASCARA P/ SOLDAR ELECTRONICA WH4450 PROFER
    ('TU7924/CAP-40FB', 'TU7924/CAP-40FB', 'sin código'),  -- CARRETILLA c/LLANT IMPON 4P ROJA PRETUL NETO CAP-4
    ('PIN-0012', '718594343556', 'sin código'),  -- PINTURA ANTICORROSIVA INDUST NEGRO 1/4 GLN AC3435-5 LANCO
    ('PIN-0011', '718594343754', 'sin código'),  -- PINTURA ANTICORROSIVA INDUST ROJO 1/4 GLN AC3437-5 LANCO
    ('TU8372/EST-25FV/', 'TU8372/EST-25FV/', 'sin código'),  -- ESCALERA F/VID 2BANDAS 6' EST-25FV
    ('PIN-0009', '718594051406', 'sin código'),  -- ESPUMA DE POLIURETANO POLY-FOAM 749ML PU5140 LANCO
    ('PIN-0010', '718594051390', 'sin código'),  -- ESPUMA DE POLIURETANO POLY-FOAM 500ML PU5139 LANCO
    ('TU0003/CAT-45SO', 'TU0003/CAT-45SO', 'sin código'),  -- CARRETILLA c/LLANT SOL 4.5P ANAR N
    ('1005-W', '1005-W', 'sin código'),  -- APAGADOR TRIPLE PLATA BLANCO #1005W EAGLE
    ('367184', '367184', 'sin código'),  -- LAMINA EXPANDIDA HOR 2.44x1.22M PR16 - 1/2"
    ('ABR-0001', '7896525089131', 'sin código'),  -- DISCO DIAMANTADO CONTINUO 4" DW47401HP DEWALT
    ('CER-0001', '7704359013164', 'sin código'),  -- CANDADO BRONCE C/LARGO 113 50MM 10651 YALE
    ('PIN-0014', '769409149894', 'sin código'),  -- PINTURA ANTICORROSIVA INDUST ROJO OXIDO 1/4 GLN 9100
    ('369946', '369946', 'sin código'),  -- VARILLA DEFORMADA 1/2" 12MM
    ('ELE-0002', '7441109003531', 'sin código'),  -- REGLETA MULTIPLE 6 TOMAS BLANCO #1135 EAGLE
    ('FON-0001', '7441018834837', 'sin código'),  -- PEGAMENTO PVC GRIS 25 GRS DURMAN
    ('369948', '369948', 'sin código'),  -- VARILLA LISA 1/4" 5.5MM
    ('HER-0004', '747752835046', 'sin código'),  -- PRENSA C 4" STANLEY 83-504
    ('ELE-0001', '6976403330980', 'sin código'),  -- CAJA CONDUIT UL 4 X 4 - 1/2"-3/4" 52151-1/2&3/4
    ('ELE-0005', '7441109000394', 'sin código'),  -- APAGADOR DOBLE PLATA BLANCO #1004W EAGLE
    ('HER-0007', '660731305616', 'sin código'),  -- TIZA EN POLVO AZUL 4OZ C/MANILA 30MTS 130561 SURTEK
    ('HER-0073', '7501206631614', 'sin código'),  -- BARRA 1" x 1.75m BAP-175
    ('HER-0072', '7501206631607', 'sin código'),  -- BARRA 1" x 1.50m NETO BAP-150
    ('HER-0002', '660731170702', 'sin código'),  -- MARTILLO DE UÑA M/METAL 16 ONZ 416TN SURTEK
    ('FON-0024', '7501206692523', 'sin código'),  -- VALVULA d/GAVETA c/ROSCA 1/2" CORO-1/2
    ('TOR-0001', '6976403330584', 'sin código'),  -- CLAVO ACERO CON ESPICHE T/ RAMSET 1 1/4" (100PZS)
    ('FON-0002', '718594248202', 'sin código'),  -- PEGAMENTO PVC WET DRY 1 OZ TP248-20 LANCO
    ('PIN-0017', '718594767185', 'sin código'),  -- SELLADOR ACRILICO SILICONIZADO BLANCO 10.1OZ CC767-18
    ('ABR-0028', '4402274202306', 'sin código'),  -- DISCO DIAM 9.0" SEGMENTADO
    ('HER-0001', '660731170023', 'sin código'),  -- MARTILLO DE UÑA M/TUBULAR 16 ONZ 416T SURTEK
    ('ABR-0026', '7506240623830', 'sin código'),  -- DISCO 5/8"x7-1/4" 60D ST-760
    ('CER-0012', '7501206663110', 'sin código'),  -- CANDADO 50mm MET CORTO CH-50P
    ('ABR-0029', '7506610217454', 'sin código'),  -- DISCO d/MALLA DIAM 4.5 CORTE PORCELAN DID-645
    ('ABR-0025', '7501206620915', 'sin código'),  -- DISCO 5/8"x7-1/4" 40D ST-740
    ('HER-0009', '7506240673095', 'sin código'),  -- ADAPTADOR HEX 1/4" 70mm PUDE-9070---C5
    ('ELE-0004', '7441109001377', 'sin código'),  -- APAGADOR SENCILLO SUPERFICIAL 10A 125V #10150V EAGLE
    ('CON-0006', '6976403331222', 'sin código'),  -- CINTA FIBRA DE VIDRIO P/ GYPSUM 2" X 90MTS (300 PIES)
    ('ELE-0017', '7501206659496', 'sin código'),  -- BRIDA EMT 1/2" 1 HOYO 10PZ AU-1/2
    ('FON-0005', '7441102800748', 'sin código'),  -- ADAPTADOR HEMBRA PVC 1 1/4"
    ('TU0205/HM-3 1/2', 'TU0205/HM-3 1/2', 'sin código'),  -- HACHA 3.5Lbs 36" HM-3 1/2M
    ('HER-0005', '888317001091', 'sin código'),  -- DESTORNILLADOR C/GRIP PH #2X6" STMT60811-840 STANLEY
    ('HER-0050', '7501206648995', 'sin código'),  -- LLAVE COMB 15mm LL1215MP
    ('TU1917/BCT-1/4X6', 'TU1917/BCT-1/4X6', 'sin código'),  -- BROCA p/CON. 0.25 1/4x 6" BCT1/4X6
    ('PIN-0016', '718594753188', 'sin código'),  -- SELLADOR ACRILICO PAINTERS BLANCO 10.1OZ CC753-18 LANCO
    ('1009a-w', '1009a-w', 'sin código'),  -- TOMA CTE DOBLE EMP POL PLATA BLAN 15A 125V 1009W EAGLE
    ('LUB-0010', '7506240653288', 'sin código'),  -- AFLOJATODO & PENETRANTE 235 ML WT-240
    ('ELE-0003', '6976403330973', 'sin código'),  -- CAJA CONDUIT UL 2 X 4 - 1/2" 58361-1/2
    ('ABR-0027', '4402274201804', 'sin código'),  -- DISCO DIAM 7.0" SEGMENTADO
    ('LUB-0007', '7501206610985', 'sin código'),  -- PROBADOR d/CORR 6-12V PROCO-20X
    ('ABR-0043', '17501206685294', 'sin código'),  -- LIJA MADERA 60 TRUPER LIMA-60
    ('JAR-0010', '7501206650486', 'sin código'),  -- TIJERA p/PODAR 1 MANO T-45
    ('ELE-0021', '7501206663813', 'sin código'),  -- EXTENSION ELEC 8mts 8x16 ATERR ERA-8X16
    ('SEG-0010', '7501206628287', 'sin código'),  -- LENTES d/SEG DEPORT TRANSP LEDE-ST
    ('ELE-0007', '7501206696781', 'sin código'),  -- TOMA DOBLE POLAR. c/PLACA COSO-DA-2
    ('PIN-0020', '769409173943', 'sin código'),  -- BROCHA EVERYDAY 1.5" 000390-15 EXPERT
    ('ABR-0036', '17501206685348', 'sin código'),  -- LIJA AL AGUA #80 TRUPER LIAG-80
    ('ABR-0039', '17501206685263', 'sin código'),  -- LIJA MADERA #36 TRUPER LIMA-36
    ('SEG-0009', '7501206628294', 'sin código'),  -- LENTES d/SEG DEPORT NEGRO LEDE-SN
    ('FON-0012', '7441018801259', 'sin código'),  -- UNION LISA PVC 1 1/4" S40 AP
    ('TU0167/MT-16/167', 'TU0167/MT-16/167', 'sin código'),  -- MARTILLO D/UÑA TUBO 16OZ MT-16
    ('TU2470/STD-22/18', 'TU2470/STD-22/18', 'sin código'),  -- SERRUCHO 22" DORADO 7dts STD-22
    ('HER-0070', '7501206640234', 'sin código'),  -- TENAZA 10" PERRA RECTA PPT-10R
    ('HER-0047', '7501206648964', 'sin código'),  -- LLAVE COMB 12mm LL1212MP
    ('TU1637/STD-24/18', 'TU1637/STD-24/18', 'sin código'),  -- SERRUCHO 24" DORADO 6dts STD-24
    ('ABR-0023', '7501206671429', 'sin código'),  -- BROCA HSS JGO 10 1/16a1/4" J-BAV-10
    ('FON-0029', '7501206641682', 'sin código'),  -- TEFLON 0.75 3/4"x7MTS CTF-3/4
    ('HER-0056', '7501206602201', 'sin código'),  -- MARCO p/SEGUETA APS-12
    ('FON-0015', '7441018802805', 'sin código'),  -- TEE LISA PVC S40 AP 3/4"
    ('HER-0040', '7501206620472', 'sin código'),  -- FORMON 125 1-1/4" FT-1 1/4
    ('ELE-0036', '7501206683439', 'sin código'),  -- AMARRAS PLAST 8.0" BLANCO CIN-1820
    ('CON-0008', '7501206634882', 'sin código'),  -- CUCHARA p/ALBAÑIL 7" MERIDA CT-7PM
    ('ELE-0024', '7501206625446', 'sin código'),  -- MULTIMETRO DIGITAL ESCOLAR MUT-830
    ('TU5778/R-14AL-P/', 'TU5778/R-14AL-P/', 'sin código'),  -- RASTRILLO 14D c/MANGO 48" R-14AL-P
    ('FON-0023', '7506240634522', 'sin código'),  -- VALV d/CONTROL RECTA 1/2X3/8 ANG-11
    ('HER-0021', '17501206673321', 'sin código'),  -- CINTA METRI 5m IMPACTO FH-5M
    ('TU0333/MA-16/167', 'TU0333/MA-16/167', 'sin código'),  -- MARTILLO D/UÑA PULIDO 16OZ MA-16
    ('HER-0042', '7501206645062', 'sin código'),  -- LLAVE AJUST 12" PET-12PB
    ('HER-0008', '888317004368', 'sin código'),  -- LAPIZ P/CARPINTERO STANLEY 47-350
    ('HER-0066', '7506240622000', 'sin código'),  -- PINZA PORTA ELECTRODO 500A PRETUL PPE-500P
    ('HER-0090', '7501206678145', 'sin código'),  -- TIJERA 8" AC INOX CURVA TINOX-8C
    ('LUB-0005', '7506240618546', 'sin código'),  -- BORNE p/BATERIA PLOMO JGO2 TEBA-2
    ('HER-0006', '888317001268', 'sin código'),  -- DESTORNILLADOR C/GRIP PLANO 1/4X6" STMT60828-840 STANLEY
    ('HER-0075', '7502309738200', 'sin código'),  -- ESCUADRA MAGNET 3" p/SOLD PRETUL ESM-3P
    ('HER-0078', '7506240691952', 'sin código'),  -- LAPIZ p/CARPINTERO 7" JG2 LAP-18
    ('CON-0010', '7501206634905', 'sin código'),  -- CUCHARA p/ALBAÑIL 9" MERIDA CT-9PM
    ('FON-0031', '7506240656999', 'sin código'),  -- PEGA PVC AZUL 145ML PPVCA-145
    ('HER-0026', '7501206664315', 'sin código'),  -- DESTOR PHILL 1/4x6 DP-1/4x6BP
    ('SEG-0012', '7501206690369', 'sin código'),  -- LENTES d/SEG LIGERO TRANSP LEN-LT
    ('HER-0076', '7502309738217', 'sin código'),  -- ESCUADRA MAGNET 4" p/SOLD PRETUL ESM-4P
    ('TOR-0002', '7506240670803', 'sin código'),  -- ESPICHE EXPANSIVO c/PERNO 3/8" TAE-3/8T
    ('ELE-0023', '7506240653042', 'sin código'),  -- LINTERNA LED 300 LUM LARE-300
    ('ELE-0033', '7501206683491', 'sin código'),  -- AMARRAS PLAST 12" BLANCO CIN-5030
    ('CER-0018', '7506610220805', 'sin código'),  -- FIJA PUERTA NEGRO c/GOMA FIPU-6
    ('HER-0064', '7501206641811', 'sin código'),  -- PIE DE REY 6" SAE/MM DIGITALCALDI-6MP
    ('LUB-0006', '7501206672327', 'sin código'),  -- BOMBA MANUAL p/INFLAR 23" BOM-TR
    ('HER-0071', '7501206637937', 'sin código'),  -- TENAZA 6" PERRA "C" c/MORDAZA FIJA PPP-6R
    ('ELE-0015', '7501206663394', 'sin código'),  -- BOMB T2 15W TWIST MINI DIA F-15EM
    ('HER-0055', '7501206643242', 'sin código'),  -- LLAVE STILLSON 10" STI-10P
    ('HER-0061', '7501206635148', 'sin código'),  -- NIVEL 36" d/3 GOTAS NP-36
    ('HER-0023', '7501206673331', 'sin código'),  -- CINTA METRI 8m IMPACTO FH-8M
    ('HER-0043', '7501206648940', 'sin código'),  -- LLAVE COMB 10mm LL1210MP
    ('HER-0037', '7501206625231', 'sin código'),  -- ESCUADRA 8" CARP AC.INOX EC8
    ('JAR-0007', '7501206674765', 'sin código'),  -- PIST p/MANG METAL RECUB 8FUNC PR-208
    ('LUB-0008', '7501206673683', 'sin código'),  -- TAPE DUCTO 50mmx10mts CDU-10X
    ('CER-0019', '7501206676202', 'sin código'),  -- FIJA PUERTA LATON c/GOMA FIPU-1
    ('TU5217/EP-22-R/1', 'TU5217/EP-22-R/1', 'sin código'),  -- ESCOBA p/JARDIN PLAST 22D c/MANG EP-22-R
    ('CER-0017', '7502309737715', 'sin código'),  -- FIJA PUERTA LATON ANT FIPU-2
    ('HER-0079', '7501206624210', 'sin código'),  -- LIMA TRIANG 6" PESADA c/MANGO LTP-6M
    ('FON-0013', '7441018811753', 'sin código'),  -- UNION LISA PVC 3" S40 AP
    ('ABR-0024', '7501206620908', 'sin código'),  -- DISCO 5/8"x7-1/4" 24D ST-724
    ('HER-0038', '7501206620441', 'sin código'),  -- FORMON 075 3/4" FT-3/4
    ('SEG-0008', '7506240658887', 'sin código'),  -- GUANTE p/SOLDADOR LARGO ROJO GU-505
    ('CON-0013', '7506240673668', 'sin código'),  -- PALIN CUAPE 44" MANGOd/FVID CA-34F NETO
    ('ELE-0027', '7501206657270', 'sin código'),  -- SOCKET 4 1/2" BAQUELITA POPL-11
    ('CON-0014', '7506240686743', 'sin código'),  -- PALIN CUAPE 45" MGOd/MAD PRETUL CA-34 NETO
    ('FON-0021', '7506240634591', 'sin código'),  -- TUBO p/LAVAMANO INOX 1/2X3/8X55cm
    ('HER-0036', '7506240667001', 'sin código'),  -- ESCUADRA ALUM p/GYPSUM 7" ET-7A
    ('TU5850/PCD-L/225', 'TU5850/PCD-L/225', 'sin código'),  -- PALA MGO LGO CUADRADA PCD-L NETO
    ('ABR-0021', '7501206674185', 'sin código'),  -- DISCO DES MET DEP 4.5x1/4x7/8ABT386
    ('HER-0041', '7501206645055', 'sin código'),  -- LLAVE AJUST 10" PET-10PB
    ('HER-0058', '7501206632482', 'sin código'),  -- NIVEL 12" d/2 GOTAS NP-12
    ('TU9839/TP-4M/102', 'TU9839/TP-4M/102', 'sin código'),  -- PIOCHA 4.0 LB c/MANG FVID 36" NETO TP-4M
    ('HER-0089', '7501206678152', 'sin código'),  -- TIJERA 7" AC INOX RECTA TINOX-7R
    ('TU6712/PRD-L/225', 'TU6712/PRD-L/225', 'sin código'),  -- PALA PR/ML PRETUL PRD-L NETO
    ('HER-0025', '7501206679913', 'sin código'),  -- COPA JGO SAE/MM 3/8" DR 25P JUDA25P
    ('HER-0068', '7506240641841', 'sin código'),  -- ROTOMART 1/2" 650W PROF. ROTO-1/2A7
    ('ELE-0016', '7506240654643', 'sin código'),  -- BOMB LED 50W ALTA POT LED-450
    ('FON-0025', '7506240630470', 'sin código'),  -- GRIFO 1/2" ABS PRETUL LL-17P
    ('HER-0062', '7501206635155', 'sin código'),  -- NIVEL 48" d/3 GOTAS NP-48
    ('LUB-0009', '7501206673676', 'sin código'),  -- TAPE DUCTO 50mmx30mts CDU-30X
    ('ELE-0032', '7506240635239', 'sin código'),  -- AMARRAS PLAST 20.0" 50cm BLANCA CIN-12055
    ('LUB-0003', '7501206668269', 'sin código'),  -- BOMBA d/AIRE MINI p/BICICLETA BOM-MI
    ('FON-0014', '7441018800375', 'sin código'),  -- TEE LISA PVC S40 AP 1/2"
    ('FON-0020', '7506240634683', 'sin código'),  -- TUBO p/INOD VINIFLEX POM 7/8X3/8X50cm FWC-P50VL
    ('HER-0029', '7501206639955', 'sin código'),  -- DESTORN JGO 5pzs COMFORT DTJ-5B
    ('ELE-0040', '7501206663714', 'sin código'),  -- EXTENSION ELEC 04mts 4x16AWG ER-4X16
    ('LUB-0004', '7506240618553', 'sin código'),  -- BORNE p/BATERIA LATON JGO2 TEBA-3
    ('ELE-0031', '7501206657430', 'sin código'),  -- TOMA 6 ENT POLARIZADO MUL-620
    ('ELE-0025', '7501206625453', 'sin código'),  -- MULTIMETRO DIGITAL PROF. MUT-33
    ('HER-0086', '7506240667421', 'sin código'),  -- TENAZA d/ARMADOR 8" PRETUL TN-8AP
    ('ELE-0034', '7501206683415', 'sin código'),  -- AMARRAS PLAST 4.0" BLANCO CIN-1810
    ('CON-0009', '7501206634899', 'sin código'),  -- CUCHARA p/ALBAÑIL 8" MERIDA CT-8PM
    ('ABR-0006', '57501206646033', 'sin código'),  -- BROCA HSS 025 1/4" BAV1/4
    ('HER-0069', '7501206643556', 'sin código'),  -- TENAZA 07" PERRA CURVA PPT-7C
    ('HER-0057', '7501206640012', 'sin código'),  -- MARCO p/SEGUETA PROF METAL APT-12
    ('HER-0039', '7501206620465', 'sin código'),  -- FORMON 100 1" FT-1
    ('ABR-0040', '17501206665722', 'sin código'),  -- LIJA MADERA 100 TRUPER LIMA-100
    ('HER-0052', '7501206649015', 'sin código'),  -- LLAVE COMB 17mm LL1217MP
    ('HER-0087', '7502309738002', 'sin código'),  -- TIJERA 6" A.INOX p/ELECTRIC TIEL-6
    ('HER-0059', '7501206630402', 'sin código'),  -- NIVEL 14" d/2 GOTAS ALUM. NP-14
    ('HER-0067', '7501206640654', 'sin código'),  -- REMACHADORA 9" RE-9
    ('JAR-0008', '7506240651994', 'sin código'),  -- SPRAY ATOMIZADOR 1 LT ATO-100
    ('HER-0085', '7501206621912', 'sin código'),  -- TENAZA CORT. PVC 42mm COT-PVC
    ('HER-0084', '7501206640944', 'sin código'),  -- NAVAJA UTIL. 6" METAL NM-6
    ('PIN-0032', '7506240653929', 'sin código'),  -- PIST p/PINT 400cc PIPI-420
    ('TU1636/STD-20/18', 'TU1636/STD-20/18', 'sin código'),  -- SERRUCHO 20" DORADO 7dts STD-20
    ('ELE-0022', '7506240602279', 'sin código'),  -- LINTERNA 9 LED RECARG LILE-9T
    ('PIN-0026', '7501206631164', 'sin código'),  -- ESPATULA TAPIZADORA 10" ETA-10
    ('TU3209/PCD-X/22', 'TU3209/PCD-X/22', 'sin código'),  -- PALA YD CUADRAD PRETUL PCD-X NETO
    ('HER-0035', '7501206630457', 'sin código'),  -- ESCUADRA 12" COMB ECT-12
    ('SEG-0005', '7501206673126', 'sin código'),  -- GUANTE CUERO/TELA REFORZ GU-235
    ('FON-0027', '7501206656709', 'sin código'),  -- GRIFO 1/2" p/MANG. BLIST LL-JAR-PB
    ('HER-0030', '7501206664476', 'sin código'),  -- DESTORN JGO 2pzs +- DUO-1/4X4BP
    ('HER-0033', '7501206625248', 'sin código'),  -- ESCUADRA 10" CARP AC.INOX EC10
    ('PIN-0024', '7501206630204', 'sin código'),  -- ESPATUL FLEX MAD 6.0" ET-6F
    ('SEG-0006', '7501206683101', 'sin código'),  -- GUANTE d/LIMPIEZA L GU-313
    ('HER-0065', '7506240621997', 'sin código'),  -- PINZA PORTA ELECTRODO 300A PRETUL PPE-300P
    ('FON-0026', '7501206695739', 'sin código'),  -- GRIFO 1/2"x3/4" p/MANG FOSET LLJ-140
    ('PIN-0029', '7506240645153', 'sin código'),  -- FELPA 9x3/8" MICROFIBRA R-ROPI-910M
    ('ABR-0031', '17501206685478', 'sin código'),  -- LIJA AL AGUA #500 TRUPER LIAG-500
    ('PIN-0028', '7501206690666', 'sin código'),  -- EXTENSION ACERO 2,4Mts p/RODILLO d/PINTAR EXTM-24
    ('SEG-0004', '7501206654897', 'sin código'),  -- FAJA p/ESPALDA AJUST MEDIANA 3 CINT FAJA-MX
    ('HER-0081', '7501206645512', 'sin código'),  -- NAVAJA UTIL. 6" METAL CUT-6X
    ('HER-0053', '7501206649039', 'sin código'),  -- LLAVE COMB 19mm LL-2019MP
    ('HER-0022', '7501206624517', 'sin código'),  -- CINTA METRI 5m PRETUL PRO-5MEB
    ('HER-0088', '7506240667438', 'sin código'),  -- TENAZA d/ARMADOR 9" PRETUL TN-9AP
    ('ABR-0022', '7501206646892', 'sin código'),  -- BROCA HSS JGO 05 1/16a1/4" JBAV-5
    ('HER-0024', '7501206624425', 'sin código'),  -- CINTA METRI 8m PRETUL PRO-8ME
    ('HER-0077', '7502309738224', 'sin código'),  -- ESCUADRA MAGNET 5" p/SOLD PRETUL ESM-5P
    ('JAR-0011', '7501206655252', 'sin código'),  -- PISTOLA 5" p/MANG METAL PIM-5
    ('ABR-0034', '17501206685447', 'sin código'),  -- LIJA AL AGUA #320 TRUPER LIAG-320
    ('HER-0027', '7501206663912', 'sin código'),  -- DESTOR PLANO 1/4x4 DR-1/4x4TP
    ('HER-0031', '7501206664506', 'sin código'),  -- DESTORN JGO 4pzs +- JD-4BP
    ('ELE-0020', '7501206663615', 'sin código'),  -- EXTENSION ELEC 06mts BLANCA ED-6B
    ('HER-0074', '7501206645376', 'sin código'),  -- CUCHILLO UTILITARIO 6" NM-6P
    ('ABR-0005', '17501206645977', 'sin código'),  -- BROCA HSS 016 5/32" BAV5/32
    ('ELE-0039', '7501206696545', 'sin código'),  -- CAPUCHONES p/CABLE 10-12 AWG CAPU-1012
    ('HER-0080', '7506240620402', 'sin código'),  -- MAZO d/HULE 16OZ PRETUL MH-16P
    ('HER-0045', '7501206645048', 'sin código'),  -- LLAVE AJUST 8" PET-8PB
    ('SEG-0011', '7501206671795', 'sin código'),  -- LENTES d/SEG NEGRO/AJUST LEN-2000N
    ('JAR-0004', '7501206696248', 'sin código'),  -- GUANTE p/JARDIN "G" GU-413
    ('ABR-0041', '17501206685317', 'sin código'),  -- LIJA MADERA 120 TRUPER LIMA-120
    ('FON-0030', '7501206699188', 'sin código'),  -- PARRILLA p/BAÑO 3 1/2" X2" RED INOX RS-602
    ('HER-0049', '7501206648988', 'sin código'),  -- LLAVE COMB 14mm LL1214MP
    ('ABR-0035', '17501206685324', 'sin código'),  -- LIJA MADERA #150 TRUPER LIMA-150
    ('ELE-0030', '7501206644911', 'sin código'),  -- TAPE ELECT 3/4x59' NEGRO UL M-33
    ('HER-0034', '7501206625255', 'sin código'),  -- ESCUADRA 12" CARP AC.INOX EC12
    ('ABR-0033', '17501206685423', 'sin código'),  -- LIJA AL AGUA #240 TRUPER LIAG-240
    ('HER-0063', '7501206641699', 'sin código'),  -- PIE DE REY 5" PRETUL VER-6P
    ('ABR-0032', '17501206685409', 'sin código'),  -- LIJA AL AGUA #180 TRUPER LIAG-180
    ('ABR-0037', '17501206685454', 'sin código'),  -- LIJA AL AGUA #360 TRUPER LIAG-360
    ('CON-0011', '7506240609971', 'sin código'),  -- FLOTA d/ESPONGA 9-1/2" FL-9NP
    ('PIN-0023', '7501206674963', 'sin código'),  -- BROCHA 300 3" PLAST BRP-3
    ('FON-0019', '7501206692462', 'sin código'),  -- VALV d/BOLA 1/2" ESRO-1/2
    ('PIN-0030', '7502309735513', 'sin código'),  -- MASKING TAPE 1/2X50M PRETUL MSK-1/2P
    ('TU1097/EM-20P/21', 'TU1097/EM-20P/21', 'sin código'),  -- ESCOBA d/JARDIN METAL 20D c/MANG EM20P
    ('ELE-0026', '7501206661741', 'sin código'),  -- REGLETA 6Ent 15A MUL-6E
    ('PIN-0034', '7501206628966', 'sin código'),  -- RODILLO s/FELPA 9" MAJA-9
    ('TU4280/PRD-P/22', 'TU4280/PRD-P/22', 'sin código'),  -- PALA YD RED. PRETUL PRD-P
    ('PIN-0039', '7501206693322', 'sin código'),  -- MASKING TAPE 1.50"x50mts AZUL MSK-1-1/2A
    ('PIN-0025', '7501206631157', 'sin código'),  -- ESPATULA TAPIZADORA 8" ETA-8
    ('ELE-0006', '7501206658635', 'sin código'),  -- TOMA HEMBRA p/EXTENS POLAR 110V c/BRIDA COR-A
    ('PIN-0027', '7501206631171', 'sin código'),  -- ESPATULA TAPIZADORA 12" ETA-12
    ('ELE-0029', '17501206646837', 'sin código'),  -- TAPE ELECT 3/4x30 NEGRO UL M-22
    ('SEG-0013', '7501206687680', 'sin código'),  -- CINTA "PRECAUCION" 300' CIDE-101
    ('PIN-0037', '7501206634332', 'sin código'),  -- ESPATUL FLEX PLAS 2.0" E2F
    ('HER-0083', '7501206645505', 'sin código'),  -- NAVAJA UTILITARIA 6" CUT-6
    ('JAR-0006', '7501206687574', 'sin código'),  -- PIST p/MANG PLAST/RECUB 7Func. PR-409
    ('ABR-0038', '17506240624667', 'sin código'),  -- LIJA AL AGUA #60 TRUPER LIAG-60
    ('HER-0032', '7506240672449', 'sin código'),  -- DESTORN JGO5 BIT PHIL #2-2" PUDE-1202
    ('PIN-0036', '7501206674932', 'sin código'),  -- BROCHA 150 1-1/2" PLAST BRP-1-1/2
    ('HER-0028', '7501206660003', 'sin código'),  -- DESARMADORES JGO2 1/4X1-1/2 JDT-2TP
    ('HER-0046', '7501206645031', 'sin código'),  -- LLAVE AJUST 6" PET-6PB
    ('ABR-0020', '7501206654941', 'sin código'),  -- DISCO CORT MET EXFINO 2 X7"X7/8 DICOF-7020
    ('JAR-0009', '7506240651987', 'sin código'),  -- SPRAY ATOMIZADOR 1/2 LT ATO-50
    ('ABR-0004', '17501206645939', 'sin código'),  -- BROCA HSS 009 3/32" BAV3/32
    ('FON-0006', '7441102800755', 'sin código'),  -- ADAPTADOR HEMBRA PVC 1 1/2"
    ('ELE-0028', '7501206658208', 'sin código'),  -- SOCKET p/INTEMPERIE POIN-10
    ('TU1574/LLP-6C/15', 'TU1574/LLP-6C/15', 'sin código'),  -- LLANA d/ALBAÑIL DENTADA LLP-6C
    ('CON-0012', '7501206635186', 'sin código'),  -- LLANA d/ALBAÑIL LISA LLP-6L
    ('ELE-0018', '7501206659441', 'sin código'),  -- ENCHUFE HULE JGO2 CL-H
    ('PIN-0038', '7501206634349', 'sin código'),  -- ESPATUL FLEX PLAS 3.0" E3F
    ('ELE-0019', '7501206663523', 'sin código'),  -- EXTENSION ELEC 03mts BLANCA ED-3B
    ('HER-0003', '660731305173', 'sin código'),  -- MACHETE T/ COLIN MANGO NEGRO 26" 130517 SURTEK
    ('PIN-0031', '7502309735537', 'sin código'),  -- MASKING TAPE 1X50M PRETUL MSK-1P
    ('PIN-0033', '7501206660676', 'sin código'),  -- PISTOLA HERR. p/CALAFATEAR PICA-E
    ('HER-0051', '7501206649008', 'sin código'),  -- LLAVE COMB 16mm LL1216MP
    ('HER-0082', '7501206641194', 'sin código'),  -- NAVAJA UTIL. 6" PLAST CUT-6PB
    ('ABR-0042', '17501206685270', 'sin código'),  -- LIJA MADERA 40 TRUPER LIMA-40
    ('HER-0044', '7501206648957', 'sin código'),  -- LLAVE COMB 11mm LL-2011MP
    ('ELE-0037', '7501206683446', 'sin código'),  -- AMARRAS PLAST 6.0" BLANCO CIN-4015
    ('ABR-0045', '7891345535684', 'sin código'),  -- DISCO NORTON BNA12 4 1/2"
    ('PIN-0018', '769409173967', 'sin código'),  -- BROCHA EVERYDAY 2.5" 000390-25 EXPERT
    ('ABR-0019', '7501206654958', 'sin código'),  -- DISCO CORT MET EXFINO 1.8 X9"X7/8 DICOF-9020
    ('PIN-0019', '769409173974', 'sin código'),  -- BROCHA EVERYDAY 3" 000390-30 EXPERT
    ('HER-0048', '7501206648971', 'sin código'),  -- LLAVE COMB 13mm LL1213MP
    ('SEG-0007', '7501206693162', 'sin código'),  -- GUANTE ELAST NITRILO GRANDE GU-123
    ('HER-0054', '7506240673002', 'sin código'),  -- LLAVE HEX 3/8" p/GOL d/TECHO MAGN PUDE-9027--C5
    ('ABR-0044', '17501206685225', 'sin código'),  -- LIJA MADERA 50 TRUPER LIMA-50
    ('ABR-0018', '7501206654927', 'sin código'),  -- DISCO CORT MET EXFINO 1.2x 4.5"X7/8 DICOF-4512
    ('ELE-0038', '7501206696552', 'sin código'),  -- CAPUCHONES p/CABLE 12-14 AWG CAPU-1214
    ('FON-0028', '7501206641675', 'sin código'),  -- TEFLON 0.50 1/2"x7MTS CTF-1/2
    ('FON-0022', '7501206697160', 'sin código'),  -- VALVULA ESFERA BOLA 1/2" s/ROSCA PLAST PVC-ES-1/2
    ('FON-0010', '7441102800267', 'sin código'),  -- UNION LISA PVC 3/4" S40 AP
    ('FON-0004', '7441018803901', 'sin código'),  -- ADAPTADOR HEMBRA PVC 3/4"
    ('FON-0007', '7441018800894', 'sin código'),  -- CODO LISO PVC 1/2" 90 S40 AP
    ('FON-0011', '7441018800610', 'sin código'),  -- UNION LISA PVC 1" S40 AP
    ('ABR-0007', '57501206646064', 'sin código'),  -- BROCA HSS 038 3/8" BAV-3/8
    ('FON-0008', '7441018801440', 'sin código'),  -- CODO LISO PVC 3/4" 90 S40 AP
    ('PIN-0035', '7501206676929', 'sin código'),  -- BROCHA 050 1/2" PLAST BRP-1/2
    ('370112', '370112', 'sin código'),  -- SPLITER DIVISOR DE SEÑAL GHS-2
    ('FON-0003', '7441018800597', 'sin código'),  -- ADAPTADOR HEMBRA PVC 1/2"
    ('FON-0018', '7441018800818', 'sin código'),  -- CODO LISO PVC 2" X 45 SANITARIO P.D
    ('ELE-0041', '7501206696026', 'sin código'),  -- GRAPA p/CABLE ELECT 10MM GCU-10B
    ('370110', '370110', 'sin código'),  -- SPLITER DIVISOR DE SEÑAL GHS-3
    ('HER-0060', '7501206630426', 'sin código'),  -- NIVEL 24" d/2 GOTAS NP-24
    ('FON-0009', '7441102806016', 'sin código'),  -- UNION LISA PVC 1/2" S40 AP
    ('JAR-0005', '7501206660867', 'sin código'),  -- MANG 2 CAPAS 1/2"x15mts PRETUL MAN-15x1/2P
    ('PIN-0021', '7501206674949', 'sin código'),  -- BROCHA 200 2" PLAST BRP-2
    ('PIN-0022', '7501206674956', 'sin código'),  -- BROCHA 250 2-1/2" PLAST BRP-2-1/2
    ('367185', '367185', 'sin código'),  -- TUBO PVC CONDUIT 1/2" X 3 MTS
    ('LUB-0002', '17501206689865', 'sin código'),  -- ACEITE 3 EN 1 MULTIUSOS 30 ML A-31-30
    ('ELE-0012', '7506240676539', 'sin código'),  -- BOMB LED 14W DIA BASIC LED-100FB
    ('CER-0004', '57501206669063', 'sin código'),  -- BISA RECT 3.0"x1-15/16" AC LAT BR-301
    ('367186', '367186', 'sin código'),  -- TUBO PVC CONDUIT 3/4" X 3 MTS
    ('ABR-0011', '7501206634516', 'sin código'),  -- BROCA p/CON. 0.32 5/16x 6" BCT5/16X6
    ('CER-0010', '7501206663103', 'sin código'),  -- CANDADO 40mm MET CORTO CH-40P
    ('JAR-0002', '7501206655412', 'sin código'),  -- ADAPTADOR "Y" PLAST p/MANGUERA AD-2P
    ('LUB-0001', '7501206689875', 'sin código'),  -- ACEITE 3 EN 1 MULTIUSOS 90 ML A-31-90
    ('CER-0003', '57501206692320', 'sin código'),  -- BISA CUAD 3.0"x3.0" LAT BC-301PP
    ('ABR-0008', '7501206623503', 'sin código'),  -- BROCA PALA 0.750 3/4" BPT-3/4
    ('ABR-0012', '7501206634547', 'sin código'),  -- BROCA p/CON. 0.38 3/8x 6" BCT3/8X6
    ('ABR-0009', '7501206623527', 'sin código'),  -- BROCA PALA 1.000 1" BPT-1
    ('ABR-0017', '7501206667910', 'sin código'),  -- CEPILLO d/ALAM 4x16 c/MANGO CEA-54
    ('ELE-0011', '7506240654612', 'sin código'),  -- BOMB LED 20W ALTA POT LED-170
    ('ELE-0010', '7501206663417', 'sin código'),  -- BOMB DIA 20W AHORR F-20E
    ('CON-0007', '7506240697978', 'sin código'),  -- CHAROLA 12" PLASTIC p/MEZCLA PRETUL CHAR-12P
    ('ABR-0010', '7501206623541', 'sin código'),  -- BROCA PALA 1.250 1-1/4" BPT-11/4
    ('FON-0016', '7441018802010', 'sin código'),  -- CODO LISO PVC 4" X 45 SANITARIO P.D
    ('SEG-0002', '7506240611615', 'sin código'),  -- CHALECO d/SEGUR AMAR c/REFL CHS-200V
    ('SEG-0003', '7506240611608', 'sin código'),  -- CHALECO d/SEGUR NARANJ c/REFLEJ CHS-200N
    ('GEN-0001', '790920120222', 'sin código'),  -- FIJADOR DE ROSCAS ARBOLOK
    ('CER-0002', '17506240640179', 'sin código'),  -- BISAGRA CUAD 4.0"x4.0" LAT BASIC BC-401PP
    ('PIN-0005', '769409155833', 'sin código'),  -- spray paint amarillo
    ('PIN-0006', '769409240744', 'sin código'),  -- spray paint azul isuzu blue
    ('PIN-0003', '769409240607', 'sin código'),  -- spray paint blanco brillante
    ('PIN-0002', '769409240645', 'sin código'),  -- spray paint blanco mate
    ('PIN-0008', '769409240751', 'sin código'),  -- spray paint dorado 317
    ('PIN-0007', '769409240690', 'sin código'),  -- spray paint gris
    ('PIN-0004', '769409240591', 'sin código'),  -- spray paint negro brillante
    ('PIN-0001', '769409240614', 'sin código'),  -- spray paint negro mate
    ('CER-0005', '7501206684436', 'sin código'),  -- CANDADO 40mm LAMIN. BASIC CM-40P
    ('JAR-0001', '7501206655405', 'sin código'),  -- ADAPTADOR "Y" ALUM. p/MANGUERA AD-2
    ('ELE-0013', '7506240654629', 'sin código'),  -- BOMB LED 30W ALTA POT LED-250
    ('HER-0020', '7501206630761', 'sin código'),  -- CINCEL 0.50 1/2"x10" C-1/2x10
    ('ABR-0014', '7501206656303', 'sin código'),  -- CEPIL d/ALAM 5/8"x3" ONDUL COPA CO-508
    ('HER-0014', '7501206638514', 'sin código'),  -- ALICATE 8" ELECT. CONFORT PEL8-PX
    ('CER-0009', '7501206684443', 'sin código'),  -- CANDADO 50mm LAMIN. BASIC CM-50P
    ('CER-0006', '7501206678923', 'sin código'),  -- CANDADO 40mm ALTA SEG. CHR-40A
    ('HER-0017', '7501206603543', 'sin código'),  -- CAUTIN ELECT. 30W 120V PRET CAU-30P
    ('ELE-0014', '7506240654636', 'sin código'),  -- BOMB LED 40W ALTA POT LED-350
    ('ABR-0002', '7501206611630', 'sin código'),  -- ASENTADOR 6"x2"x1" 2 CARAS PIAS-109
    ('HER-0016', '7501206665510', 'sin código'),  -- CAUTIN ELECT. 30W 120V CAU-30
    ('ABR-0013', '7506240621645', 'sin código'),  -- CEPIL d/ALAM 3"x5/8" COP/TRENZ CT-608X
    ('HER-0010', '7501206641293', 'sin código'),  -- ALICATE 7" DIAGONAL T202-7
    ('CER-0013', '7506240629191', 'sin código'),  -- CANDADO p/BICI c/LLAVE 10MM CB-10
    ('ABR-0003', '7501206611623', 'sin código'),  -- ASENTADOR 8"x2"x1" 2 CARAS PIAS-108
    ('JAR-0003', '7501206652190', 'sin código'),  -- ASPERSOR PULS PLAST 2vias ASPP11X
    ('HER-0012', '7501206667781', 'sin código'),  -- ALICATE 7" PICUDA T203-7
    ('CER-0008', '7501206678930', 'sin código'),  -- CANDADO 50mm ALTA SEG. CHR-50A
    ('HER-0018', '7501206665541', 'sin código'),  -- CAUTIN ELECT. 45W 120V CAU-45
    ('FON-0017', '7441018801969', 'sin código'),  -- REDUCCION SANITARIA PVC 6" A 4"
    ('ELE-0009', '7501206663455', 'sin código'),  -- BOMB 65W TWIST 110V A.POT F-65EC
    ('ABR-0016', '7501206640845', 'sin código'),  -- CEPIL d/ALAM 5/8"x4" COPA CO-510
    ('HER-0011', '7501206641200', 'sin código'),  -- ALICATE 7" ELECT. T201-7
    ('HER-0019', '7501206665534', 'sin código'),  -- CAUTIN ELECT. 60W 120V CAU-60
    ('HER-0013', '7501206641217', 'sin código'),  -- ALICATE 8" ELECT. T201-8
    ('CER-0015', '7501206609569', 'sin código'),  -- CERR BOTON CROMO MATE c/LLAVE BALCMRP
    ('ABR-0015', '7506240621669', 'sin código'),  -- CEPIL d/ALAM 4"x5/8" COP/TRENZ CT-610X
    ('CON-0001', '57501206645951', 'sin código'),  -- MORTERO P/ PEGAR PORCELANATO GRIS 20KGS ZURQUI
    ('HER-0015', '7501206641224', 'sin código'),  -- ALICATE 9" ELECT. T201-9
    ('CER-0011', '7506240638551', 'sin código'),  -- CANDADO 65MM RECUB ANTIPAL COR-65ZP
    ('ELE-0008', '7501206691151', 'sin código'),  -- BOMB 85W TWIST 110V A.POT F-85EC
    ('CER-0016', '7501206677148', 'sin código'),  -- CERR p/PORTON IZQ INS.FACIL CS-75I
    ('CER-0007', '7501206617496', 'sin código'),  -- CANDADO 40mm LAMIN. JGO4 BASIC CM-40X4P
    ('TU3712/CM-50X4P', 'TU3712/CM-50X4P', 'sin código'),  -- CANDADO 50mm LAMIN. JGO4 BASIC CM-50X4P
    ('CER-0014', '7506240633778', 'sin código'),  -- CERR p/PORTON DER 2CIL p/CORREDIZA INSTAFACIL CS
    ('13050071', '013050071', 'ceros a la izquierda'),  -- GRILLETE 3/16" (4.7MM)
    ('15130037', '015130037', 'ceros a la izquierda'),  -- TENSOR GALVANIZADO GANCHO/OJO 3/8" (M-10)
    ('14080052', '014080052', 'ceros a la izquierda'),  -- ADAPTADOR P/TRAMPA PVC 1 1/2" 13588 EASMAN
    ('13000006', '013000006', 'ceros a la izquierda'),  -- ADAPTADOR TOMA A SOCKET 125V 600W #738 BAGLR
    ('13147602', '013147602', 'ceros a la izquierda'),  -- LAMPARA EMPOTRAR LED 3CCT 9W 720LM 15KHRS PROFER
    ('14200232', '014200232', 'ceros a la izquierda'),  -- REDUCCION LISA PVC 1" A 3/4" S40 AP
    ('14200657', '014200657', 'ceros a la izquierda'),  -- TRAMPA PVC SANITARIO P DWV 2"
    ('14180212', '014180212', 'ceros a la izquierda'),  -- VALVULA D/BOLA PVC LISA PROFER 1" KRA
    ('14180211', '014180211', 'ceros a la izquierda'),  -- VALVULA D/BOLA PVC LISA PROFER 3/4" 4577 BRA
    ('14050432', '014050432', 'ceros a la izquierda'),  -- ACCESORIO PARA INODORO DUAL OT-08L PROFER
    ('15060506', '015060506', 'ceros a la izquierda'),  -- ALICATE ELECTRICISTA 8" 968 SURTEK
    ('15060505', '015060505', 'ceros a la izquierda'),  -- ALICATE ELECTRICISTA 9" 967 SURTEK
    ('15060691', '015060691', 'ceros a la izquierda'),  -- CALIBRADOR 22 HOJAS 107326 SURTEK
    ('14080065', '014080065', 'ceros a la izquierda'),  -- CHUPON UNIVERSAL P/TRAMPA P/LAVAMANOS
    ('12050012', '012050012', 'ceros a la izquierda'),  -- DILUYENTE ESPIRITU MINERAL GLN MS107-4 LANCO
    ('14080038', '014080038', 'ceros a la izquierda'),  -- EXTENSION P/PANTRY ABS 1 1/2" 30005 EZ-FLO
    ('14050521', '014050521', 'ceros a la izquierda'),  -- FLANGE PARA INODORO PVC FLEXIBLE CORE 4" PB-205 PROFER
    ('14180094', '014180094', 'ceros a la izquierda'),  -- LAVAMANOS BLANCO S/ ACCESORIOS 4" 510? PROFER
    ('22140017', '022140017', 'ceros a la izquierda'),  -- MALLA HEXAGONAL 1" X 36 X 100 CAL 22 (16.5 LBS) ROLLO
    ('15100411', '015100411', 'ceros a la izquierda'),  -- MAZO C/MANGO FIBRA VIDRIO 2 LBS MAR? SURTEK
    ('15100414', '015100414', 'ceros a la izquierda'),  -- MAZO C/MANGO FIBRA VIDRIO 6 LBS MAR? SURTEK
    ('15100421', '015100421', 'ceros a la izquierda'),  -- MAZO C/MANGO MADERA 2 LBS MAR? SURTEK
    ('12120020', '012120020', 'ceros a la izquierda'),  -- PINTURA ACRITER BLANCO 1/4 GLN 100 MODELO
    ('12140004', '012140004', 'ceros a la izquierda'),  -- PINTURA ESMALTE FAST DRY BLANCO GLN 10000 MODELO
    ('14200231', '014200231', 'ceros a la izquierda'),  -- REDUCCION LISA PVC 1" A 1/2" S40 AP
    ('12050008', '012050008', 'ceros a la izquierda'),  -- THINNER ACRILICO 1/4 GLN
    ('12050009', '012050009', 'ceros a la izquierda'),  -- THINNER ACRILICO GLN
    ('14180075', '014180075', 'ceros a la izquierda'),  -- VALVULA CHECK HORIZONTAL 1" 1209 PROFER
    ('14180073', '014180073', 'ceros a la izquierda'),  -- VALVULA CHECK HORIZONTAL 1/2" 1209 PROFER
    ('14080100', '014080100', 'ceros a la izquierda'),  -- VALVULA CHECK HORIZONTAL 2" 1209 PROFER
    ('14180076', '014180076', 'ceros a la izquierda'),  -- VALVULA CHECK HORIZONTAL 3/4" 1209 PROFER
    ('14180001', '014180001', 'ceros a la izquierda'),  -- VALVULA CISTERNA C/FLOTADOR 1/2" SA-104A PB PROFER
    ('15060690', '015060690', 'ceros a la izquierda'),  -- CALIBRADOR 12 HOJAS 107323 SURTEK
    ('15060693', '015060693', 'ceros a la izquierda'),  -- CALIBRADOR 32 HOJAS 107329 SURTEK
    ('13147603', '013147603', 'ceros a la izquierda'),  -- LAMPARA EMPOTRAR LED 3CCT 12W 960LM 15KHRS PROFER
    ('16040532', '016040532', 'ceros a la izquierda'),  -- POLBA P/PINZA 1 1/2" 75KGS 1510377 SURTEK
    ('14180082', '014180082', 'ceros a la izquierda'),  -- TRAMPA P/LAVAMANOS PVC FLEX 1 1/4" 3701 OREJA
    ('15130054', '015130054', 'ceros a la izquierda'),  -- TENSOR GALVANIZADO GANCHO/OJO 5/16" (M-8)
    ('14200240', '014200240', 'ceros a la izquierda'),  -- REDUCCION LISA PVC 2" A 1/2" S40 AP
    ('16080730', '016080730', 'ceros a la izquierda'),  -- TORNILLO GYPSUM GALV C/ ARANDELA P/BROCA 1/2"X8
    ('15130053', '015130053', 'ceros a la izquierda'),  -- TENSOR GALVANIZADO GANCHO/OJO 1/4" (M-6)
    ('16010003', '016010003', 'ceros a la izquierda'),  -- BRIDA P/MANGUERA SIN FIN GALV 1/2" 523 PROFER
    ('14200230', '014200230', 'ceros a la izquierda'),  -- REDUCCION LISA PVC 3/4" A 1/2" S40 AP
    ('21650040', '021650040', 'ceros a la izquierda'),  -- ANGULO PARA GYPSUM 1 X 1 X 10 PIES
    ('21650051', '021650051', 'ceros a la izquierda'),  -- CANAL SOMBRERO P/ GYPSUM 12 PIES
    ('15060050', '015060050', 'ceros a la izquierda'),  -- HOJA P/CUCHILLA RETRACTIL 5 PZS STANLEY 11-921
    ('21650030', '021650030', 'ceros a la izquierda'),  -- RIEL PARA GYPSUM 1 5/8 X 10 PIES
    ('21650031', '021650031', 'ceros a la izquierda'),  -- RIEL PARA GYPSUM 2 1/2 X 10 PIES
    ('16000600', '016000600', 'ceros a la izquierda'),  -- ACEITE MULTIUSO 5.5 OZ 52005 WD40
    ('13010479', '013010479', 'ceros a la izquierda'),  -- ALAMBRE CABLEADO THHN 14 AWG VERDE CAJA CONDUCEN
    ('44001003', '044001003', 'ceros a la izquierda'),  -- Alambre Recocido # 18
    ('63923200049', '063923200049', 'ceros a la izquierda'),  -- BIDON DE GAOLINA 5L
    ('12090254', '012090254', 'ceros a la izquierda'),  -- BROCHA EVERYDAY 2" 000390-20 EXPERT
    ('21260162', '021260162', 'ceros a la izquierda'),  -- ESCALERA F/ VIDRIO TIJERA 8 PIES 225LBS C-3217-08 CUPRUM
    ('12170036', '012170036', 'ceros a la izquierda'),  -- FASTYL NEGRO GLN 545-700 SUR
    ('76174119213', '076174119213', 'ceros a la izquierda'),  -- HOJAS DE USO PARA TRABAJO PESADO
    ('15150191', '015150191', 'ceros a la izquierda'),  -- MACHETE T/ COLIN MANGO NEGRO 24" 130516 SURTEK
    ('21250069', '021250069', 'ceros a la izquierda'),  -- MARCO P/ PUERTA PINO ROSY NAT 1.00 X 2.20 MTS 31X58MM
    ('12100003', '012100003', 'ceros a la izquierda'),  -- MEMBRANA P/ IMPERMEABILIZAR 1.1 MTS ANCHO (METRO) SIKA
    ('1001231', '001001231', 'ceros a la izquierda'),  -- Perlin Negro 1 1/4 x 3 x 1.20mm
    ('1001052', '001001052', 'ceros a la izquierda'),  -- Perlin Negro 2 x 4 x 1.35mm
    ('21150005', '021150005', 'ceros a la izquierda'),  -- PLYWOOD 18mm (3/4) 4 x 8 "B/B"
    ('21250005', '021250005', 'ceros a la izquierda'),  -- PUERTA FIBRAN 6 TABLEROS 0.70 X 2.10 35 mm
    ('21250006', '021250006', 'ceros a la izquierda'),  -- PUERTA FIBRAN 6 TABLEROS 0.80 X 2.10 35 mm
    ('21650032', '021650032', 'ceros a la izquierda'),  -- RIEL PARA GYPSUM 3 5/8 X 10 PIES
    ('12170092', '012170092', 'ceros a la izquierda'),  -- TAPAGOTERA IMPERFAST ROJA 1/4 GLN 405-307 SUR
    ('9001067', '009001067', 'ceros a la izquierda'),  -- Tubo Estruct. Cua. 2 x 1.50 mm
    ('9003022', '009003022', 'ceros a la izquierda'),  -- Tubo Galvanizado Cua. 50 x 1.20 mm Segunda
    ('21650022', '021650022', 'ceros a la izquierda'),  -- PARAL PARA GYPSUM 3 5/8 X 10 PIES
    ('28877321806', '028877321806', 'ceros a la izquierda'),  -- DISCO P/CORTAR METAL FINO 4 1/2" X 1.2MM X 7/8" DEWALT
    ('9001065', '009001065', 'ceros a la izquierda'),  -- Tubo Estruct. Cua. 2 x 1.20mm
    ('1001002', '001001002', 'ceros a la izquierda'),  -- Perlin Negro 1 1/2 x 3 x 1.20mm TUBO
    ('76174156126', '076174156126', 'ceros a la izquierda'),  -- SIERRA BIMETAL 12 X 18 STANLEY 15-612
    ('21310001', '021310001', 'ceros a la izquierda'),  -- TUBO PVC SDR 13.5 (320 PSI) 1/2" X 6 MTS
    ('13010481', '013010481', 'ceros a la izquierda'),  -- ALAMBRE CABLEADO THHN 12 AWG BLANCO CAJA CONDUCEN
    ('13010482', '013010482', 'ceros a la izquierda'),  -- ALAMBRE CABLEADO THHN 12 AWG NEGRO CAJA CONDUCEN
    ('13010483', '013010483', 'ceros a la izquierda'),  -- ALAMBRE CABLEADO THHN 12 AWG ROJO CAJA CONDUCEN
    ('9001021', '009001021', 'ceros a la izquierda'),  -- Tubo Estruct. Cua. 1 x 1.20 mm.
    ('21310058', '021310058', 'ceros a la izquierda'),  -- TUBO PVC SDR 64 (SANITARIO) 4" X 6 MTS
    ('12130044', '012130044', 'ceros a la izquierda'),  -- PINTURA ANTICORROSIVA INDUST NEGRO 1/4 GLN 9109 MODELO
    ('21310046', '021310046', 'ceros a la izquierda'),  -- TUBO PVC SDR 64 (SANITARIO) 3" X 6 MTS
    ('24003008', '024003008', 'ceros a la izquierda'),  -- Lamina Lisa Galvanizada 914 x 2440 x 0.40mm
    ('9003024', '009003024', 'ceros a la izquierda'),  -- Tubo Galvanizado Cua. 50 x 1.50 mm Segunda
    ('21310005', '021310005', 'ceros a la izquierda'),  -- TUBO PVC SDR 17 (250 PSI) 1" X 6 MTS
    ('22003067', '022003067', 'ceros a la izquierda'),  -- Lamina A70 Galvanizada 3.66mt x 0.35mm
    ('1001004', '001001004', 'ceros a la izquierda'),  -- Perlin Negro 1 1/2 x 3 x 1.35mm
    ('21260053', '021260053', 'ceros a la izquierda'),  -- ESCALERA ALUMINIO 2B LIGERA 6 PIES SC-2314-06 SCALA
    ('9001025', '009001025', 'ceros a la izquierda'),  -- Tubo Estruct. Cua. 1 x 1.50 mm
    ('1001050', '001001050', 'ceros a la izquierda'),  -- Perlin Negro 2 x 4 x 1.20mm TUBO
    ('21310010', '021310010', 'ceros a la izquierda'),  -- TUBO PVC SDR 41 (100 PSI) 1 1/4" X 6 MTS
    ('21310021', '021310021', 'ceros a la izquierda'),  -- TUBO PVC SDR 41 (100 PSI) 1 1/2" X 6 MTS
    ('10001071', '010001071', 'ceros a la izquierda'),  -- Tubo Estruct. Rec. 1 1/2 x 3 x 1.35 mm Segunda
    ('10003040', '010003040', 'ceros a la izquierda'),  -- Tubo Galvanizado Rec. 1 1/2 x 3 x 1.35mm Segunda
    ('21310003', '021310003', 'ceros a la izquierda'),  -- TUBO PVC SDR 17 (250 PSI) 3/4" X 6 MTS
    ('22003065', '022003065', 'ceros a la izquierda'),  -- Lamina A70 Galvanizada 3.66mt x 0.30mm
    ('76174474428', '076174474428', 'ceros a la izquierda'),  -- TIZA C/MANILA 30M STANLEY 47-442
    ('21040202', '021040202', 'ceros a la izquierda'),  -- REPELLO T/ THIN SET BLANCO 20 KGS NORQUI
    ('21310031', '021310031', 'ceros a la izquierda'),  -- TUBO PVC SDR 64 (SANITARIO) 2" X 6 MTS
    ('21650020', '021650020', 'ceros a la izquierda'),  -- PARAL PARA GYPSUM 1 5/8 X 10 PIES
    ('24003007', '024003007', 'ceros a la izquierda'),  -- Lamina Lisa Galvanizada 914 x 2440 x 0.30mm
    ('76174841046', '076174841046', 'ceros a la izquierda'),  -- ALICATE CORTE DIAGONAL 5" STANLEY 84-104
    ('15160176', '015160176', 'ceros a la izquierda'),  -- DISCO P/CORTAR METAL FINO 7" X 1.2MM X 7/8" DEWALT DW8427
    ('16040710', '016040710', 'ceros a la izquierda'),  -- TEIPE EMPAQUE TRANSP 2" X 110 YDS PA626 PROFER
    ('14200868', '014200868', 'ceros a la izquierda'),  -- CURVA CONDUIT PVC 1/2" GR
    ('21650061', '021650061', 'ceros a la izquierda'),  -- ESQUINERO PLASTICO PARA GYPSUM 10 PIES
    ('15140113', '015140113', 'ceros a la izquierda'),  -- MASCARA P/SOLDAR PROFER
    ('28874945401', '028874945401', 'ceros a la izquierda'),  -- DISCO P/DESBASTAR METAL 4 1/2 X 1/4 X 7/8 DEWALT DW44540
    ('15110352', '015110352', 'ceros a la izquierda'),  -- BARRA DE UÑA HEXAGONAL 3/4 X 24" BU60 SURTEK
    ('21050043', '021050043', 'ceros a la izquierda'),  -- CARRETILLA 4.5 PIES CUB (65LT) R-14 SOLIDA TY044B PROFER
    ('15110351', '015110351', 'ceros a la izquierda'),  -- BARRA DE UÑA HEXAGONAL 5/8 X 18" BU45 SURTEK
    ('28874020450', '028874020450', 'ceros a la izquierda'),  -- ADAPTADOR MAGNETICO P/PUNTAS DEWALT DW2045
    ('13020061', '013020061', 'ceros a la izquierda'),  -- APAGADOR SENCILLO PLATA BLANCO #1000W EAGLE
    ('15140123', '015140123', 'ceros a la izquierda'),  -- VIDRIO CLARO P/MASCARA SOLDAR 108X50X3MM PROFER
    ('14200869', '014200869', 'ceros a la izquierda'),  -- CURVA CONDUIT PVC 3/4" GR
    ('21650021', '021650021', 'ceros a la izquierda'),  -- PARAL PARA GYPSUM 2 1/2 X 10 PIES
    ('15150189', '015150189', 'ceros a la izquierda'),  -- MACHETE T/ COLIN MANGO NEGRO 20" 130514 SURTEK
    ('15070258', '015070258', 'ceros a la izquierda'),  -- LIMA TRIANGULAR REGULAR 8" JK RT08
    ('16080287', '016080287', 'ceros a la izquierda'),  -- TORNILLO GYPSUM NEGRO 1 1/2 X 6 P/BROCA
    ('28874020023', '028874020023', 'ceros a la izquierda'),  -- PUNTA P/TALADRO PHILLIPS #2X1" 2PZS (BLI) DW2002Z DEWALT
    ('14200863', '014200863', 'ceros a la izquierda'),  -- CONECTOR CONDUIT PVC 1/2"
    ('14200875', '014200875', 'ceros a la izquierda'),  -- UNION CONDUIT PVC 3/4" GR
    ('28874020221', '028874020221', 'ceros a la izquierda'),  -- PUNTA P/TALADRO PHILLIPS #2X2" (BLI) DW2022Z DEWALT
    ('51125874649', '051125874649', 'ceros a la izquierda'),  -- DISCO DE CORTE 3M SILVER 4 1/2"
    ('15140124', '015140124', 'ceros a la izquierda'),  -- VIDRIO OSCURO #12 P/MASCARA SOLDAR PROFER
    ('14200864', '014200864', 'ceros a la izquierda'),  -- CONECTOR CONDUIT PVC 3/4"
    ('14200874', '014200874', 'ceros a la izquierda'),  -- UNION CONDUIT PVC 1/2" GR
    ('16080266', '016080266', 'ceros a la izquierda'),  -- TORNILLO GYPSUM NEGRO ROSCA GR 1 1/2X6 P/FINA
    ('63001006', '063001006', 'ceros a la izquierda'),  -- Estribo Liso 100 x 100 x 5.50mm (C&D)
    ('88381445320', '088381445320', 'ceros a la izquierda'),  -- DISCOF FLAP/LAMINADO MAKITA 4-12 X 1/4 X7/8
    ('368890', '368890', 'sin código'),  -- CLAVO D/ACERO P/CONCRETO 2"
    ('16080075', '016080075', 'ceros a la izquierda'),  -- GOLOSO P/TECHO PUNTA D/BROCA 14 X 1 1/2
    ('16080076', '016080076', 'ceros a la izquierda')  -- GOLOSO P/TECHO PUNTA D/BROCA 14 X 2
)
update public.products p
set barcode = f.barcode
from fix f
where p.sku = f.sku
  and coalesce(p.barcode, '') <> f.barcode
returning p.sku, p.name as producto, p.barcode as codigo_nuevo, f.motivo;
