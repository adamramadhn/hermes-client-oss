"""Latar 8-bit: pixel-art source for the canvas backgrounds in globals.css.

Prints the data-URI SVGs used by the --scene-sky / --scene-hills tokens
(Terang clouds + hills, Gelap starfield + hills). One grid char = one 4px
block once CSS scales the SVG (crispEdges, integer scale). Edit a grid or a
colour here, run `python3 scripts/generate-latar-8bit.py`, paste the value
into the matching token in src/app/globals.css.
"""
import math
def svg(w,h,grid_layers,colors):
    # grid_layers: list of (x0,y0,rows)
    rects=[]
    for x0,y0,rows in grid_layers:
        for y,row in enumerate(rows):
            x=0
            while x<len(row):
                c=row[x]
                if c=='.': x+=1; continue
                s=x
                while x<len(row) and row[x]==c: x+=1
                rects.append((colors[c],x0+s,y0+y,x-s))
    by={}
    for col,x,y,w_ in rects: by.setdefault(col,[]).append(f"M{x} {y}h{w_}v1h-{w_}z")
    paths=''.join(f"<path fill='{c}' d='{''.join(d)}'/>" for c,d in by.items())
    s=f"<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 {w} {h}' width='{w}' height='{h}' shape-rendering='crispEdges'>{paths}</svg>"
    return "url(\"data:image/svg+xml," + s.replace('#','%23').replace('<','%3C').replace('>','%3E').replace('"',"'") + "\")"
CLOUD_A=[
".........WWWW...........",
".......WWWWWWWW.........",
"...WWWWWWWWWWWWW.WWW....",
"..WWWWWWWWWWWWWWWWWWWW..",
".WWWWWWWWWWWWWWWWWWWWWW.",
"WWWWWWWWWWWWWWWWWWWWWWWW",
"SSWWWWWWWWWWWWWWWWWWWWSS",
"..SSSSSSSSSSSSSSSSSSSS..",
]
CLOUD_B=[
"....WWWW......",
"..WWWWWWWW.WW.",
".WWWWWWWWWWWWW",
"WWWWWWWWWWWWWW",
"SWWWWWWWWWWWWS",
".SSSSSSSSSSSS.",
]
def hills(W=80,H=18):
    rows=[['.']*W for _ in range(H)]
    def back(x): return round(10+4*math.cos((x-22)/W*2*math.pi*1))  # height
    def front(x): return round(5+3*math.cos((x-60)/W*2*math.pi*2))
    for x in range(W):
        hb=back(x); hf=front(x)
        for y in range(H):
            d=H-y  # height from bottom
            if d<=hf:
                rows[y][x]='E' if d==hf else 'F'
            elif d<=hb:
                if d>=hb-1: rows[y][x]='B' if (x+y)%2==0 else '.'
                else: rows[y][x]='B'
    return [''.join(r) for r in rows]
H=hills()
STARS=[["."]*60 for _ in range(60)]
pts=[(4,6),(23,3),(41,11),(55,5),(12,22),(33,27),(50,34),(7,41),(27,47),(45,52),(17,57),(58,45)]
for i,(x,y) in enumerate(pts):
    STARS[y][x]='D'
plus=[(36,8),(9,31),(52,24),(31,40)]
for x,y in plus:
    for dx,dy in [(0,0),(1,0),(-1,0),(0,1),(0,-1)]:
        STARS[y+dy][x+dx]='P' if (dx,dy)!=(0,0) else 'C'
STARS=[''.join(r) for r in STARS]
out={}
out['light_clouds']=svg(120,40,[(6,5,CLOUD_A),(72,20,CLOUD_B)],{'W':'#FFFCF4','S':'#EADCC1'})
out['light_hills']=svg(80,18,[(0,0,H)],{'B':'#EDE0C4','F':'#E3D0AA','E':'#D6BF92'})
out['dark_hills']=svg(80,18,[(0,0,H)],{'B':'#0F0F12','F':'#121216','E':'#17171C'})
out['dark_stars']=svg(60,60,[(0,0,STARS)],{'D':'#141418','P':'#141418','C':'#1B1B21'})
for k,v in out.items(): print(f'{k}:\n{v}\n')
