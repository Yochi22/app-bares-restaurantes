//! Aritmética monetaria entera (centavos). Nunca floats: el "arqueo al centavo"
//! solo es posible sin IEEE-754.

pub type Minor = i64;

pub const fn to_minor(whole: i64, frac: i64) -> Minor {
    whole * 100 + frac
}

pub fn format_minor(minor: Minor, symbol: &str) -> String {
    let sign = if minor < 0 { "-" } else { "" };
    let abs = minor.abs();
    format!("{sign}{symbol} {}.{:02}", abs / 100, abs % 100)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn money_is_exact() {
        assert_eq!(to_minor(10, 50), 1050);
        assert_eq!(format_minor(1050, "$"), "$ 10.50");
    }
}
