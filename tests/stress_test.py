import asyncio
import httpx
import uuid
import time

BASE_URL = "http://localhost:8000/api/v1"

SAMPLE_SLACK_MESSAGES = [
    ("Icon Pkg: W 71 St ✅ 10 deployed, 3 sos cleared, 1 to service external", "photo_71.jpg"),
    ("W 71: 8 functional, cleaned station", None),
    ("Albany St. 15 bikes ready, 2 to warehouse", "photo_albany.jpg"),
    ("E 102 St: 6 rdy, 1 picked up", None)
]

async def send_slack_update(client, index):
    msg_template, photo = SAMPLE_SLACK_MESSAGES[index % len(SAMPLE_SLACK_MESSAGES)]
    payload = {
        "client_msg_id": f"stress_msg_{uuid.uuid4()}",
        "route_thread_id": "thread_active_shift_1",
        "user_name": f"associate_{index % 5}",
        "text": msg_template,
        "photo_url": f"https://slack.com/files/{photo}" if photo else None
    }
    
    start = time.perf_counter()
    res = await client.post(f"{BASE_URL}/ingress/slack", json=payload)
    latency_ms = (time.perf_counter() - start) * 1000
    return res.status_code, latency_ms

async def query_station_bff(client, station_id=133):
    start = time.perf_counter()
    res = await client.get(f"{BASE_URL}/stations/{station_id}")
    latency_ms = (time.perf_counter() - start) * 1000
    return res.status_code, latency_ms

async def run_stress_test(concurrency=50, total_requests=200):
    print(f"\n🚀 STARTING JOCO OS STRESS TEST ({total_requests} requests, concurrency={concurrency})...\n")
    
    async with httpx.AsyncClient(timeout=10.0) as client:
        ingress_tasks = [send_slack_update(client, i) for i in range(total_requests)]
        ingress_results = await asyncio.gather(*ingress_tasks)
        
        ingress_latencies = [lat for status, lat in ingress_results if status == 200]
        print(f"✅ Slack Ingress: {len(ingress_latencies)}/{total_requests} succeeded")
        print(f"   • Mean Latency: {sum(ingress_latencies)/len(ingress_latencies):.2f} ms")
        print(f"   • Max Latency:  {max(ingress_latencies):.2f} ms")

        bff_tasks = [query_station_bff(client) for _ in range(total_requests)]
        bff_results = await asyncio.gather(*bff_tasks)
        
        bff_latencies = [lat for status, lat in bff_results if status == 200]
        print(f"\n✅ Station BFF:   {len(bff_latencies)}/{total_requests} succeeded")
        print(f"   • Mean Latency: {sum(bff_latencies)/len(bff_latencies):.2f} ms")
        print(f"   • Max Latency:  {max(bff_latencies):.2f} ms\n")

if __name__ == "__main__":
    asyncio.run(run_stress_test(concurrency=50, total_requests=200))
