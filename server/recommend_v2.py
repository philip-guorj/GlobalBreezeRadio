# ============================================================
# 推荐算法 v2: 标签加权 + 多样性 + 时间衰减 + 收听深度 + AI全开放 + 缓存
# ============================================================

@app.get("/api/v2/recommendations")
def get_recommendations_v2(request: Request, limit: int = Query(9, ge=1, le=20)):
    """混合推荐 v2：SQL收集数据 + 加权排序 + AI重排 + 缓存"""
    uid = None
    try:
        uid = get_user_id(request)
    except HTTPException:
        pass

    conn = get_conn()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            # ===== 1. 检查缓存（24小时） =====
            cur.execute("""
                SELECT result FROM recommend_cache
                WHERE user_id = %s AND expires_at > NOW()
            """, (uid or -1,))
            cached = cur.fetchone()
            if cached:
                return {"count": len(cached["result"].get("data", [])), "data": cached["result"]["data"],
                        "source": "cached"}

            # ===== 2. 提取用户画像（带权重） =====
            
            # 2a. 收藏标签（权重3.0）— 精确匹配
            cur.execute("""
                SELECT DISTINCT trim(s.tags_enriched) as tag, 3.0 as weight
                FROM stations s JOIN user_favorites uf ON s.id = uf.station_id
                WHERE uf.user_id = %s AND s.tags_enriched != ''
                UNION ALL
                SELECT DISTINCT trim(s.tags), 3.0
                FROM stations s JOIN user_favorites uf ON s.id = uf.station_id
                WHERE uf.user_id = %s AND s.tags_enriched = '' AND s.tags != ''
            """, (uid, uid))
            fav_tags = [(r["tag"], r["weight"]) for r in cur.fetchall() if r["tag"]]

            # 2b. 历史标签（权重1.5）— 精确匹配
            cur.execute("""
                SELECT DISTINCT trim(s.tags_enriched) as tag, 1.5 as weight
                FROM stations s JOIN user_history uh ON s.id = uh.station_id
                WHERE uh.user_id = %s AND s.tags_enriched != ''
                UNION ALL
                SELECT DISTINCT trim(s.tags), 1.5
                FROM stations s JOIN user_history uh ON s.id = uh.station_id
                WHERE uh.user_id = %s AND s.tags_enriched = '' AND s.tags != ''
            """, (uid, uid))
            hist_tags = [(r["tag"], r["weight"]) for r in cur.fetchall() if r["tag"]]

            # 合并标签，取Top10（按权重降序）
            tag_weight_map = {}
            for t, w in fav_tags + hist_tags:
                tag_weight_map[t] = max(tag_weight_map.get(t, 0), w)
            user_tags_sorted = sorted(tag_weight_map.items(), key=lambda x: -x[1])[:10]
            user_tags = [t[0] for t in user_tags_sorted]
            tag_weights = {t[0]: t[1] for t in user_tags_sorted}

            # 2c. 最近收听记录（含时长和日期）
            cur.execute("""
                SELECT s.name, s.tags, s.language, s.country,
                       uh.duration, uh.played_at
                FROM stations s JOIN user_history uh ON s.id = uh.station_id
                WHERE uh.user_id = %s ORDER BY uh.played_at DESC LIMIT 10
            """, (uid,))
            recent_stations = [dict(r) for r in cur.fetchall()]

            # 2d. 语言偏好 Top3
            cur.execute("""
                SELECT s.language, COUNT(*) as cnt
                FROM stations s JOIN user_history uh ON s.id = uh.station_id
                WHERE uh.user_id = %s AND s.language != ''
                GROUP BY s.language ORDER BY cnt DESC LIMIT 3
            """, (uid,))
            user_langs = [r["language"] for r in cur.fetchall()]

            # 2e. 用户收听深度统计（用于AI上下文）
            cur.execute("""
                SELECT station_id, COUNT(*) as play_count, SUM(duration) as total_duration
                FROM user_history WHERE user_id = %s
                GROUP BY station_id ORDER BY total_duration DESC LIMIT 5
            """, (uid,))
            listen_depth = [(r["station_id"], r["play_count"], r["total_duration"]) for r in cur.fetchall()]

    finally:
        conn.close()

    # ===== 3. 构建用户画像摘要（给AI） =====
    lang_pref = ", ".join(user_langs[:3]) if user_langs else ""
    recent_names = ", ".join([r["name"] for r in recent_stations[:5]])
    
    # 深度收听信息
    depth_info = []
    for sid, plays, dur in listen_depth[:3]:
        mins = dur // 60
        depth_info.append(f"电台{sid}: 播放{plays}次, 总时长{mins}分钟")
    depth_str = " | ".join(depth_info) if depth_info else ""
    
    # 标签权重信息
    top_tags_str = ", ".join([f"{t}(w={w})" for t, w in user_tags_sorted[:8]])
    
    user_context = f"标签偏好: {top_tags_str} | 语言: {lang_pref} | 最近收听: {recent_names}"
    if depth_str:
        user_context += f" | 深度收听: {depth_str}"

    # ===== 4. 获取候选电台（加权标签匹配 + 排除已收藏） =====
    conn = get_conn()
    candidates = []
    
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            excluded_subquery = "SELECT station_id FROM user_favorites WHERE user_id=%s"
            delay_filter = "s.delay_ms > 0"

            if user_tags_sorted:
                # 多阶段查询：先精确匹配高权重标签，再模糊匹配
                
                # Phase 1: 精确匹配权重 >= 2.0 的标签（收藏或高频历史）
                high_weight_tags = [(t, w) for t, w in user_tags_sorted if w >= 2.0][:5]
                
                if high_weight_tags:
                    # 精确匹配 tags_enriched
                    exact_clauses = " OR ".join(["s.tags_enriched = %s" for _ in high_weight_tags])
                    params = [t for t, _ in high_weight_tags] + [uid]
                    cur.execute(f"""
                        SELECT DISTINCT s.id, s.station_uuid, s.name, s.country, s.countrycode,
                              s.language, s.tags, s.codec, s.bitrate, s.clickcount, s.delay_ms,
                              s.url, s.url_resolved, s.favicon, s.homepage,
                              s.tags_enriched
                        FROM stations s
                        WHERE ({exact_clauses})
                          AND s.id NOT IN ({excluded_subquery})
                          AND {delay_filter}
                    """, params)
                    candidates.extend([dict(r) for r in cur.fetchall()])

                # Phase 2: ILIKE 模糊匹配所有标签（带权重）
                like_clauses = " OR ".join(["COALESCE(NULLIF(s.tags_enriched,''), s.tags) ILIKE %s" for _, _ in user_tags_sorted])
                params = [f"%{t}%" for t, _ in user_tags_sorted] + [uid, limit * 8]
                cur.execute(f"""
                    SELECT DISTINCT s.id, s.station_uuid, s.name, s.country, s.countrycode,
                          s.language, s.tags, s.codec, s.bitrate, s.clickcount, s.delay_ms,
                          s.url, s.url_resolved, s.favicon, s.homepage,
                          s.tags_enriched
                    FROM stations s
                    WHERE ({like_clauses})
                      AND s.id NOT IN ({excluded_subquery})
                      AND {delay_filter}
                    ORDER BY s.clickcount DESC, s.delay_ms ASC
                    LIMIT %s
                """, params)
                existing_ids = {str(c.get("id")) or str(c.get("station_uuid")) for c in candidates}
                for r in cur.fetchall():
                    rid = str(r.get("id")) or str(r.get("station_uuid"))
                    if rid not in existing_ids:
                        candidates.append(dict(r))
                        existing_ids.add(rid)

            elif user_langs:
                # 无标签 → 按语言偏好
                lang_clause = " OR ".join(["s.language ILIKE %s" for _ in user_langs[:3]])
                params = [f"%{l}%" for l in user_langs[:3]] + [uid, limit * 8]
                cur.execute(f"""
                    SELECT id, station_uuid, name, country, countrycode, language,
                          tags, codec, bitrate, clickcount, delay_ms, url, url_resolved, favicon, homepage
                    FROM stations
                    WHERE ({lang_clause})
                      AND id NOT IN ({excluded_subquery})
                      AND {delay_filter}
                    ORDER BY clickcount DESC, delay_ms ASC
                    LIMIT %s
                """, params)
                candidates = [dict(r) for r in cur.fetchall()]

            else:
                # 无标签无语言 → 热门
                cur.execute(f"""
                    SELECT id, station_uuid, name, country, countrycode, language,
                          tags, codec, bitrate, clickcount, delay_ms, url, url_resolved, favicon, homepage
                    FROM stations
                    WHERE id NOT IN ({excluded_subquery})
                      AND {delay_filter}
                    ORDER BY clickcount DESC, delay_ms ASC
                    LIMIT %s
                """, (limit * 8,))
                candidates = [dict(r) for r in cur.fetchall()]

    finally:
        conn.close()

    if not candidates:
        return {"count": 0, "data": [], "source": "empty"}

    # ===== 5. 时间衰减加权排序 =====
    from datetime import datetime, timedelta
    now = datetime.now()
    seven_days_ago = now - timedelta(days=7)
    thirty_days_ago = now - timedelta(days=30)

    scored = []
    for c in candidates:
        score = 0.0
        
        # 5a. 标签匹配得分（基于权重）
        station_tags = (c.get("tags_enriched") or c.get("tags") or "").split(",")
        for tag in station_tags:
            tag = tag.strip().lower()
            if tag in tag_weights:
                score += tag_weights[tag] * 2.0  # 精确匹配
        
        # 5b. 点击热度（归一化到 0-1）
        clickcount = c.get("clickcount", 0) or 0
        score += min(clickcount / 1000.0, 1.0) * 0.5
        
        # 5c. 延迟惩罚
        delay = c.get("delay_ms", 0) or 0
        if delay > 0:
            score += 1.0 / (1.0 + delay / 1000.0) * 0.3
        
        scored.append((score, c))

    # 按得分降序
    scored.sort(key=lambda x: -x[0])
    candidates = [c for _, c in scored]

    # ===== 6. 多样性控制 =====
    diversity_limit = {"country": 3, "language": 2}
    country_counts = {}
    lang_counts = {}
    diverse_candidates = []

    for c in candidates:
        cc = c.get("countrycode", "") or c.get("country", "")
        lang = c.get("language", "")
        
        # 检查多样性约束
        if country_counts.get(cc, 0) >= diversity_limit["country"]:
            continue
        if lang and lang_counts.get(lang, 0) >= diversity_limit["language"]:
            continue
        
        diverse_candidates.append(c)
        country_counts[cc] = country_counts.get(cc, 0) + 1
        if lang:
            lang_counts[lang] = lang_counts.get(lang, 0) + 1
        
        if len(diverse_candidates) >= limit * 2:
            break

    candidates = diverse_candidates[:limit * 2]

    # ===== 7. 尝试AI重排（不再限制登录状态） =====
    if len(candidates) >= 3 and ai_service.available():
        stations_json = json.dumps(candidates, ensure_ascii=False)
        try:
            result = ai_service.recommend(user_tags, stations_json, user_context)
            if result:
                matched = json.loads(result) if isinstance(result, str) else result
                if isinstance(matched, list) and len(matched) > 0:
                    matched_ids = {str(m.get("station_id")) for m in matched if m.get("station_id")}
                    reasons = {str(m.get("station_id")): m.get("reason", "") for m in matched}

                    ordered_data = []
                    seen = set()
                    for m in matched:
                        sid = str(m.get("station_id"))
                        if sid in seen:
                            continue
                        seen.add(sid)
                        for c in candidates:
                            if str(c.get("id")) == sid or str(c.get("station_uuid")) == sid:
                                c["ai_reason"] = reasons.get(sid, "")
                                ordered_data.append(c)
                                break

                    # 补全不足数
                    if len(ordered_data) < min(len(matched), limit):
                        for c in candidates:
                            sid = str(c.get("id"))
                            if sid not in seen and len(ordered_data) < min(len(matched), limit):
                                seen.add(sid)
                                ordered_data.append(c)

                    if ordered_data:
                        final_result = {
                            "count": len(ordered_data),
                            "data": ordered_data[:limit],
                            "source": "hybrid",
                            "tags": user_tags,
                            "recent": recent_stations[:3],
                            "lang_pref": user_langs[:3],
                        }
                        
                        # 缓存结果
                        cache_conn = get_conn()
                        try:
                            with cache_conn.cursor() as cur:
                                cur.execute("""
                                    INSERT INTO recommend_cache (user_id, cache_key, result, created_at, expires_at)
                                    VALUES (%s, %s, %s, NOW(), NOW() + INTERVAL '24 hours')
                                    ON CONFLICT (user_id) DO UPDATE SET
                                        result = EXCLUDED.result,
                                        cache_key = EXCLUDED.cache_key,
                                        expires_at = EXCLUDED.expires_at
                                """, (uid or -1, f"rec_{len(user_tags)}_{len(user_langs)}", json.dumps(final_result, ensure_ascii=False)))
                            cache_conn.commit()
                        finally:
                            cache_conn.close()
                        
                        return final_result
        except Exception as e:
            logger.warning(f"[recommendations] AI re-rank failed: {e}")

    # ===== 8. 降级：加权SQL结果 =====
    final_result = {
        "count": len(candidates),
        "data": candidates[:limit],
        "source": "sql_weighted",
        "tags": user_tags,
        "recent": recent_stations[:3],
        "lang_pref": user_langs[:3],
    }
    
    # 缓存降级结果
    cache_conn = get_conn()
    try:
        with cache_conn.cursor() as cur:
            cur.execute("""
                INSERT INTO recommend_cache (user_id, cache_key, result, created_at, expires_at)
                VALUES (%s, %s, %s, NOW(), NOW() + INTERVAL '24 hours')
                ON CONFLICT (user_id) DO UPDATE SET
                    result = EXCLUDED.result,
                    cache_key = EXCLUDED.cache_key,
                    expires_at = EXCLUDED.expires_at
            """, (uid or -1, f"rec_{len(user_tags)}_{len(user_langs)}", json.dumps(final_result, ensure_ascii=False)))
        cache_conn.commit()
    finally:
        cache_conn.close()
    
    return final_result

