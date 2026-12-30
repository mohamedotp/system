import { NextResponse } from "next/server";
import { getConnection, getConnection2 } from "@/lib/oracle";
import { getSession } from "@/lib/auth";

export async function GET(req) {
    const session = await getSession();
    if (!session) {
        return NextResponse.json(
            { success: false, error: "غير مصرح بالوصول" },
            { status: 401 }
        );
    }

    const { searchParams } = new URL(req.url);

    const fromDate = searchParams.get("fromDate");
    const toDate = searchParams.get("toDate");
    const search = searchParams.get("search");
    const docCategory = searchParams.get("docCategory");
    const status = searchParams.get("status");
    const allPending = searchParams.get("allPending") === "true";
    const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(searchParams.get("limit") || "10", 10) || 10));

    const empNum = session.empNum;
    let connection;

    try {
        connection = await getConnection2();

        // ==========================================
        // نتحقق أولاً هل مستخدم المكاتبات عنده
        // صلاحية الوصول لـ SALARY.SYSTEM_NOTIFICATIONS
        // ==========================================
        let hasSalaryAccess = false;
        try {
            await connection.execute(
                `SELECT 1 FROM SALARY.SYSTEM_NOTIFICATIONS WHERE ROWNUM = 1`,
                {},
                { maxRows: 1 }
            );
            hasSalaryAccess = true;
        } catch (accessErr) {
            console.warn("⚠️ No access to SALARY.SYSTEM_NOTIFICATIONS from doc user. Notifications will be skipped in export query.");
            hasSalaryAccess = false;
        }

        // ==========================================
        // بناء الـ Query بناءً على الصلاحية
        // ==========================================
        const notifsSentSubquery = hasSalaryAccess
            ? `(SELECT XMLAGG(XMLELEMENT(E, e_notif_r.EMP_NAME || ' (' || TO_CHAR(n_sent.CREATED_AT, 'DD/MM HH24:MI') || ') : ' || n_sent.MESSAGE || ' | ') ORDER BY n_sent.CREATED_AT DESC).EXTRACT('//text()').GETCLOBVAL()
                    FROM SALARY.SYSTEM_NOTIFICATIONS n_sent
                    JOIN EMP_DOC e_notif_r ON n_sent.RECEIVER_ID = e_notif_r.EMP_NUM
                    WHERE n_sent.DOC_NO = r.DOC_NO 
                    AND n_sent.SENDER_ID = :empNum
                    AND NVL(n_sent.IS_MANUAL, 0) = 1) as NOTIFS_SENT_STR`
            : `NULL as NOTIFS_SENT_STR`;

        const notifsReceivedSubquery = hasSalaryAccess
            ? `(SELECT XMLAGG(XMLELEMENT(E, e_notif_s.EMP_NAME || ' (' || TO_CHAR(n_rec.CREATED_AT, 'DD/MM HH24:MI') || ') : ' || n_rec.MESSAGE || ' | ') ORDER BY n_rec.CREATED_AT DESC).EXTRACT('//text()').GETCLOBVAL()
                    FROM SALARY.SYSTEM_NOTIFICATIONS n_rec
                    JOIN EMP_DOC e_notif_s ON n_rec.SENDER_ID = e_notif_s.EMP_NUM
                    WHERE n_rec.DOC_NO = r.DOC_NO 
                    AND n_rec.RECEIVER_ID = :empNum
                    AND NVL(n_rec.IS_MANUAL, 0) = 1) as NOTIFS_RECEIVED_STR`
            : `NULL as NOTIFS_RECEIVED_STR`;

        let whereClause = ` WHERE r.PLACE_C = :empNum`;
        const binds = { empNum };

        if (!allPending) {
            if (fromDate && toDate) {
                whereClause += `
                    AND TRUNC(r.DOC_DATE)
                    BETWEEN TO_DATE(:fromDate, 'YYYY-MM-DD')
                    AND TO_DATE(:toDate, 'YYYY-MM-DD')
                `;
                binds.fromDate = fromDate;
                binds.toDate = toDate;
            }
        }

        if (search) {
            whereClause += `
                AND (
                    UPPER(d.SUBJECT) LIKE UPPER(:search)
                    OR r.DOC_NO LIKE :search
                    OR UPPER(r.DOC_NO) LIKE UPPER(:search)
                    OR UPPER(eg.EMP_NAME) LIKE UPPER(:search)
                )
            `;
            binds.search = `%${search}%`;
        }

        if (docCategory === "incoming") {
            whereClause += ` AND d.DOC_TYPE = 27`;
        }

        if (docCategory === "internal") {
            whereClause += ` AND d.DOC_TYPE <> 27`;
        }

        if (status === "answered") {
            whereClause += ` AND r.ANSERED = 1`;
        }

        if (status === "pending") {
            whereClause += ` AND (r.ANSERED = 0 OR r.ANSERED IS NULL OR r.ANSERED <> 1)`;
        }

        const startRow = (page - 1) * limit + 1;
        const endRow = page * limit;

        // 1. استعلام خفيف لجلب أرقام المكاتبات للصفحة الحالية + الإجمالي بدون CLOB أو XMLAGG
        const keysQuery = `
            SELECT DOC_NO, TOTAL_COUNT FROM (
                SELECT inner_k.DOC_NO,
                       COUNT(*) OVER() AS TOTAL_COUNT,
                       ROW_NUMBER() OVER (ORDER BY inner_k.MAX_DOC_DATE DESC) AS RN
                FROM (
                    SELECT r.DOC_NO, MAX(r.DOC_DATE) AS MAX_DOC_DATE
                    FROM RECIP_GEHA_NEW r
                    LEFT JOIN DOC_DATA_NEW d ON r.DOC_NO = d.DOC_NO
                    LEFT JOIN EMP_DOC eg ON r.GEHA_C = eg.EMP_NUM
                    ${whereClause}
                    GROUP BY r.DOC_NO
                ) inner_k
            )
            WHERE RN BETWEEN :startRow AND :endRow
            ORDER BY RN
        `;

        const keysResult = await connection.execute(
            keysQuery,
            { ...binds, startRow, endRow },
            { maxRows: limit }
        );

        let totalCount = 0;
        const pageDocNos = (keysResult.rows || []).map(r => {
            totalCount = Number(r[1] || 0);
            return r[0];
        });

        if (pageDocNos.length === 0 && page > 1) {
            const countRes = await connection.execute(
                `SELECT COUNT(DISTINCT r.DOC_NO)
                 FROM RECIP_GEHA_NEW r
                 LEFT JOIN DOC_DATA_NEW d ON r.DOC_NO = d.DOC_NO
                 LEFT JOIN EMP_DOC eg ON r.GEHA_C = eg.EMP_NUM
                 ${whereClause}`,
                binds
            );
            totalCount = Number(countRes.rows?.[0]?.[0] || 0);
        }

        let rows = [];
        if (pageDocNos.length > 0) {
            const docPlaceholders = pageDocNos.map((_, idx) => `:dn${idx}`).join(',');
            const detailBinds = { ...binds };
            pageDocNos.forEach((dn, idx) => {
                detailBinds[`dn${idx}`] = dn;
            });

            const detailQuery = `
                SELECT r.DOC_NO, 
                       MAX(r.DOC_DATE) as DOC_DATE,
                       TO_CHAR(MAX(r.DOC_DATE), 'YYYY-MM-DD HH24:MI') as DOC_DATE_STR,
                       MAX(d.SUBJECT) as SUBJECT,
                       XMLAGG(XMLELEMENT(E, eg.EMP_NAME || ' | ') ORDER BY eg.EMP_NAME).EXTRACT('//text()').GETCLOBVAL() as GEHA_NAME,
                       XMLAGG(XMLELEMENT(E, eg.SEC_N || ' | ') ORDER BY eg.EMP_NAME).EXTRACT('//text()').GETCLOBVAL() as GEHA_SEC,
                       XMLAGG(XMLELEMENT(E, NVL(r.SEEN_FLAG, 0) || ' | ') ORDER BY eg.EMP_NAME).EXTRACT('//text()').GETCLOBVAL() as GEHA_SEEN_FLAGS,
                       XMLAGG(XMLELEMENT(E, NVL(TO_CHAR(r.SEEN_DATE, 'YYYY-MM-DD HH24:MI'), 'N/A') || ' | ') ORDER BY eg.EMP_NAME).EXTRACT('//text()').GETCLOBVAL() as GEHA_SEEN_DATES,
                       MAX(a.ANSERED_DESC) as ANSERED_DESC,
                       MAX(st.SITUATION_DESC) as SITUATION_DESC,
                       MAX(dk.DOC_DESC_A) as DOC_DESC_A,
                       MAX(d.FILE_ATTACH) as FILE_ATTACH,
                       MAX(d.FLAG) as FLAG,
                       MAX(r.ANSERED) as ANSERED,
                       MAX(d.FILE_NAME) as FILE_NAME,
                       MAX(d.DOC_TYPE) as DOC_TYPE,
                       MAX(d.TRANS_TYPE) as TRANS_TYPE,
                       MAX(r.GEHA_C) as GEHA_C,
                       MAX(r.SEEN_FLAG) as SEEN_FLAG,
                       TO_CHAR(MAX(r.SEEN_DATE), 'YYYY-MM-DD HH24:MI') as SEEN_DATE_STR,
                       TO_CHAR(MAX(r.SEND_DATE), 'YYYY-MM-DD HH24:MI:SS') as SEND_DATE_STR,
                       MAX(NVL(d.MAIN_DOC, d.DOC_NO)) as NODE_ID,
                       ${notifsSentSubquery},
                       ${notifsReceivedSubquery}
                FROM RECIP_GEHA_NEW r
                LEFT JOIN DOC_DATA_NEW d ON r.DOC_NO = d.DOC_NO
                LEFT JOIN ANSERED_TYPE a ON r.ANSERED = a.ANSERED_C
                LEFT JOIN DOC_KIND dk ON d.DOC_TYPE = dk.DOC_KIND
                LEFT JOIN SITUATION_TYPE st ON r.SITUATION = st.SITUATION_C
                LEFT JOIN EMP_DOC eg ON r.GEHA_C = eg.EMP_NUM
                ${whereClause}
                AND r.DOC_NO IN (${docPlaceholders})
                GROUP BY r.DOC_NO
                ORDER BY MAX(r.DOC_DATE) DESC
            `;

            const result = await connection.execute(detailQuery, detailBinds, { maxRows: limit });
            const columns = result.metaData.map(col => col.name);

            rows = result.rows.map(row => {
                const obj = {};
                row.forEach((val, idx) => {
                    let processedVal = val;
                    if (typeof val === 'string') {
                        // إزالة تاغات XML في حال وجودها وفك ترميز الرموز الخاصة
                        processedVal = val.replace(/<E>/g, '').replace(/<\/E>/g, '')
                                         .replace(/&amp;/g, '&')
                                         .replace(/&lt;/g, '<')
                                         .replace(/&gt;/g, '>')
                                         .replace(/&quot;/g, '"')
                                         .replace(/&apos;/g, "'")
                                         .replace(/ \| $/, '');
                    }
                    obj[columns[idx]] = processedVal;
                });
                return obj;
            });
        }

        // --- جلب المرفقات من الجدول الجديد لجميع المكاتبات الناتجة ---
        if (rows.length > 0) {
            const nodeIds = Array.from(new Set(rows.map(r => r.NODE_ID)));

            const CHUNK_SIZE = 1000;
            let allAttachments = [];

            for (let i = 0; i < nodeIds.length; i += CHUNK_SIZE) {
                const chunk = nodeIds.slice(i, i + CHUNK_SIZE);
                const placeholders = chunk.map((_, idx) => `:d${idx}`).join(',');
                const attBinds = {};
                chunk.forEach((d, idx) => attBinds[`d${idx}`] = d);

                const attQuery = `
                    SELECT DOC_NO, FILE_PATH, FILE_DESC, ATTACH_TYPE, PLACE_C,
                           TO_CHAR(DOC_DATE, 'YYYY-MM-DD HH24:MI:SS') as ATTACH_DATE,
                           NVL(MAIN_DOC, DOC_NO) as MAIN_DOC_NODE
                    FROM ATTACHMENTS
                    WHERE MAIN_DOC IN (${placeholders}) OR DOC_NO IN (${placeholders})
                    ORDER BY DOC_DATE DESC
                `;

                const attResult = await connection.execute(attQuery, attBinds);
                allAttachments.push(...attResult.rows.map(r => ({
                    DOC_NO: r[0],
                    FILE_PATH: r[1],
                    FILE_DESC: r[2],
                    ATTACH_TYPE: r[3],
                    PLACE_C: r[4],
                    ATTACH_DATE: r[5],
                    MAIN_DOC_NODE: r[6]
                })));
            }

            rows.forEach(row => {
                const seenPaths = new Set();
                row.ATTACHMENTS_LIST = allAttachments
                    .filter(a => a.MAIN_DOC_NODE === row.NODE_ID)
                    .filter(a => {
                        if (seenPaths.has(a.FILE_PATH)) return false;
                        seenPaths.add(a.FILE_PATH);
                        return true;
                    });
            });
        }

        return NextResponse.json({
            success: true,
            count: totalCount,
            page,
            limit,
            totalPages: Math.ceil(totalCount / limit),
            data: rows
        });

    } catch (err) {
        console.error("Outbox API Error:", err);
        return NextResponse.json(
            { success: false, error: err.message || "Database error" },
            { status: 500 }
        );
    } finally {
        if (connection) {
            await connection.close();
        }
    }
}

export const dynamic = "force-dynamic";
