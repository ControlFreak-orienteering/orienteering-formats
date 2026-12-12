# Symbol test sheets

`make-sheets.ts` makes four OCAD 2018 files that hold every symbol in a map file, laid out so
that each drawing rule can be compared with OCAD's own export:

1. points (three angles) and areas (hole, curve, object angle, shared edge, very small)
2. lines (lengths around the dash limits, both directions, corners, corner and dash points,
   curves, closed)
3. paint order (every line over every area), text, and odd geometry
4. symbols made by the script, where one field is changed at a time

```
bun tools/symbol-test/make-sheets.ts <map with the symbols.ocd> <output folder> [name]
```

Five black 4 mm squares on each sheet are used to line up the images, and the `.json` beside
it says where every test is. **Do not commit the sheets or the exports**: the symbol sets and
maps belong to others, and this repository is public.
