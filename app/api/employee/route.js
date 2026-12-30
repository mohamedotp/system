import { NextResponse } from "next/server";
import { getConnection } from "@/lib/oracle";
import { getSession } from "@/lib/auth";

export async function GET(req) {
  const session = await getSession();

  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const empNum = searchParams.get("empNum");
  const rawMonth = searchParams.get("month");
  const validMonth = rawMonth && /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : null;

  if (empNum !== session.empNum) {
    return NextResponse.json({ success: false, error: "Forbidden: You can only view your own data" }, { status: 403 });
  }

  let connection;
  try {
    connection = await getConnection();

    // جلب الشهور المتاحة للموظف من جدول general
    const monthsRes = await connection.execute(
      `SELECT DISTINCT TO_CHAR(up_date, 'YYYY-MM') AS month_key
       FROM general
       WHERE emp_num = :emp_num
         AND flag = 1
         AND up_date IS NOT NULL
       ORDER BY month_key DESC`,
      { emp_num: empNum }
    );
    const availableMonths = (monthsRes.rows || []).map(r => r[0]).filter(Boolean);

    const monthFilterSql = validMonth ? "AND TO_CHAR(g.up_date, 'YYYY-MM') = :month" : "";
    const bindParams = validMonth ? { emp_num: empNum, month: validMonth } : { emp_num: empNum };

    const result = await connection.execute(
      `SELECT 
    m.emp_num,
    m.emp_name,
    g.*,
    es.empstat_n AS status_name,
    s.sec_n AS sector_name,

    -- الخصومات الخاصة بالموظف
    (
        SELECT NVL(SUM(d1.ded_val),0)
        FROM deddata d1
        WHERE d1.last_flag = 1
        AND d1.ded_cod between 139 and 149
          AND d1.d_emp_num = m.emp_num
    ) AS club_subscription,

    -- إجمالي الخصومات الثابتة للموظف
    (
        SELECT NVL(SUM(d2.ded_val),0)
        FROM deddata d2
        WHERE d2.last_flag = 1
          AND d2.d_emp_num = m.emp_num
    ) AS fixed_deductions,

    dc.ded_n AS deduction_name,
    d.ded_cod,
    d.ded_val  AS deduction_value,
    d.ded_org  AS deduction_organization,
    d.ded_stay AS deduction_stay

FROM main_mast m

LEFT JOIN (
    SELECT *
    FROM (
        SELECT 
            g.*,
            ROW_NUMBER() OVER (
                PARTITION BY g.emp_num
                ORDER BY g.up_date DESC
            ) AS rn
        FROM general g
        WHERE g.flag = 1
        ${monthFilterSql}
    )
    WHERE rn = 1
) g
    ON m.emp_num = g.emp_num

LEFT JOIN deddata d
    ON d.d_emp_num = m.emp_num
   AND d.last_flag = 1
   
LEFT JOIN sector s 
    ON s.sec_no = g.nmber

LEFT JOIN empstat es
    ON es.empstat_c = g.status_c

LEFT JOIN deduction dc 
    ON dc.ded_c = d.ded_cod

WHERE m.emp_num = :emp_num

ORDER BY 
    s.sec_n,
    d.ded_cod`
      ,
      bindParams
    );

    const columns = result.metaData.map(c => c.name);
    const rows = result.rows.map(row => {
      const obj = {};
      row.forEach((val, idx) => {
        obj[columns[idx]] = val;
      });
      return obj;
    });

    let selectedMonth = validMonth || "";
    if (!selectedMonth && rows[0]?.UP_DATE) {
      const d = new Date(rows[0].UP_DATE);
      if (!isNaN(d.getTime())) {
        selectedMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      }
    }
    if (!selectedMonth && availableMonths.length > 0) {
      selectedMonth = availableMonths[0];
    }

    return NextResponse.json({
      success: true,
      count: rows.length,
      availableMonths,
      selectedMonth,
      data: rows
    });

  } catch (err) {
    console.error("Database API Error:", err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  } finally {
    if (connection) await connection.close();
  }
}

export const dynamic = "force-dynamic";
