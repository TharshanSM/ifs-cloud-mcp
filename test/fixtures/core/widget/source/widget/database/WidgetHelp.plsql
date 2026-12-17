-----------------------------------------------------------------------------
--  Logical unit: WidgetHelp
-----------------------------------------------------------------------------

PROCEDURE Add_Line (
   order_no_ IN VARCHAR2,
   text_     IN VARCHAR2 )
IS
BEGIN
   -- Widget_Order_API.Set_Released(order_no_);  (a comment, not a call)
   Widget_Order_API.Set_Released(order_no_);
END Add_Line;
