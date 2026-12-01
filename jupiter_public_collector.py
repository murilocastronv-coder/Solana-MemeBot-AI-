import json, math, os, threading, time
from datetime import datetime, timezone
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.request import Request, urlopen
from urllib.parse import urlencode
URL="https://perps-api.jup.ag/v1/market-stats"
MARKETS={"BTC":"3NZ9JMVBmGAqocybic2c7LQCJScmgsAZ6vQqTDzcqmJh","ETH":"7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs","SOL":"So11111111111111111111111111111111111111112"}
LOCK=threading.Lock()
data={s:deque(maxlen=2880) for s in MARKETS}
errors={}
def timestamp(): return datetime.now(timezone.utc).isoformat()
def poll():
    while True:
        for symbol,mint in MARKETS.items():
            try:
                req=Request(URL+"?"+urlencode({"mint":mint}),headers={"User-Agent":"JupiterResearch/1.0","Accept":"application/json"})
                with urlopen(req,timeout=15) as r: raw=json.load(r)
                price=float(raw["price"])
                if not math.isfinite(price) or price<=0: raise ValueError("Invalid price")
                sample={"time":timestamp(),"price_usd":price}
                with LOCK:
                    data[symbol].append(sample)
                    errors.pop(symbol,None)
                print(symbol,json.dumps(sample),flush=True)
            except Exception as ex:
                with LOCK: errors[symbol]={"time":timestamp(),"error":str(ex)}
                print(symbol,"ERROR",str(ex),flush=True)
        time.sleep(60)
class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        path=self.path.split("?")[0]
        if path not in ("/","/health","/prices","/history"):
            self.send_error(404)
            return
        with LOCK:
            result={"mode":"public_read_only","source":URL,"initial_virtual_capital_usd":50,"trading_enabled":False,"markets":{s:{"last":v[-1] if v else None,"samples":len(v),"error":errors.get(s)} for s,v in data.items()},"note":"Memory only; history resets on restart. No orders, wallets, or historical backtests."}
            if path=="/history": result["history"]={s:list(v) for s,v in data.items()}
        body=json.dumps(result,ensure_ascii=False,indent=2).encode()
        self.send_response(200)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Content-Length",str(len(body)))
        self.end_headers()
        self.wfile.write(body)
if __name__=="__main__":
    threading.Thread(target=poll,daemon=True).start()
    ThreadingHTTPServer(("0.0.0.0",int(os.environ.get("PORT","10000"))),Handler).serve_forever()
